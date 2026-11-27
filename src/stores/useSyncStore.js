import { create } from 'zustand'
import { getRecordId, isNetworkFailure, sendSyncItem } from '../services/syncEngine'
import useCourseStore from './useCourseStore'
import useDiscussionStore from './useDiscussionStore'
import useGroupStore from './useGroupStore'
import { clearSyncQueue, enqueueSyncItem, readSyncQueue, removeSyncItem, updateSyncItem, writeSyncQueue } from '../utils/syncQueueStorage'

let syncRunId = 0

const replaceDiscussionIdInReplyQueue = (localDiscussionId, serverDiscussionId) => {
  const queue = readSyncQueue().map((item) =>
    item.type === 'CREATE_REPLY' && String(item.payload.discussionId) === String(localDiscussionId)
      ? { ...item, payload: { ...item.payload, discussionId: serverDiscussionId } }
      : item
  )
  writeSyncQueue(queue)
}

const replaceLocalGroupIdInJoinQueue = (localGroupId, serverGroupId) => {
  if (String(localGroupId) === String(serverGroupId)) return
  const queue = readSyncQueue().map((item) =>
    item.type === 'JOIN_GROUP' && String(item.payload.groupId) === String(localGroupId)
      ? { ...item, payload: { ...item.payload, groupId: serverGroupId } }
      : item
  )
  writeSyncQueue(queue)
}

const getRequestUrl = (error) => {
  const { baseURL, url } = error?.config || {}
  if (!url) return undefined
  if (/^https?:\/\//i.test(url)) return url
  return `${(baseURL || '').replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`
}

const getRequestPayload = (item, error) => {
  if (item.type === 'CREATE_REPLY') {
    return { content: item.payload.content, author: item.payload.author }
  }
  const data = error?.config?.data
  if (typeof data !== 'string') return data
  try {
    return JSON.parse(data)
  } catch {
    return data
  }
}

const restoreQueuedItem = (item) => {
  const { localId, ...payload } = item.payload
  if (item.type === 'CREATE_COURSE') {
    const store = useCourseStore.getState()
    if (!store.courses.some((course) => String(course.id) === String(localId))) {
      store.addCourse({ ...payload, id: localId }, false)
    }
  } else if (item.type === 'ENROLL_COURSE') {
    const store = useCourseStore.getState()
    const courseId = payload.courseId ?? localId
    if (!store.courses.some((course) => String(course.id) === String(courseId))) {
      store.addCourse({ ...payload.course, id: courseId, userId: payload.userId }, false)
    } else {
      store.setCourseSyncStatus(courseId, 'pending')
    }
  } else if (item.type === 'CREATE_DISCUSSION') {
    const store = useDiscussionStore.getState()
    if (!store.posts.some((post) => String(post.id) === String(localId))) {
      store.addPost({ ...payload, id: localId }, false)
    }
  } else if (item.type === 'CREATE_GROUP') {
    const store = useGroupStore.getState()
    if (!store.groups.some((group) => String(group.id) === String(localId))) {
      store.addGroup({ ...payload, id: localId }, false)
    } else {
      store.setGroupSyncStatus(localId, item.status === 'failed' ? 'failed' : 'pending')
    }
  } else if (item.type === 'JOIN_GROUP') {
    const store = useGroupStore.getState()
    const group = store.groups.find((candidate) => String(candidate.id ?? candidate._id) === String(payload.groupId))
    if (!group) return
    const savedUser = typeof localStorage === 'undefined'
      ? null
      : JSON.parse(localStorage.getItem('collablearn_user') || 'null')
    const existingMember = (group.members || []).some((member) =>
      String(member?.localId) === String(localId) ||
      String(member?.userId ?? member?.id ?? member?._id) === String(payload.userId)
    )
    if (!existingMember) {
      store.updateGroup({
        ...group,
        members: [...(group.members || []), {
          id: payload.userId ?? localId,
          userId: payload.userId,
          localId,
          name: savedUser?.name || 'You',
          role: 'Member',
          status: item.status === 'failed' ? 'failed' : 'pending'
        }],
        membersPending: true,
        localChangesPending: true
      })
    } else {
      store.setGroupMembershipSyncStatus(
        payload.groupId,
        localId,
        payload.userId,
        item.status === 'failed' ? 'failed' : 'pending',
        item.error
      )
    }
  } else if (item.type === 'CREATE_GROUP_POST') {
    const store = useGroupStore.getState()
    const group = store.groups.find((candidate) => String(candidate.id ?? candidate._id) === String(payload.groupId))
    if (store.hasSyncedGroupPost(payload.groupId, localId)) return
    if (group && !(group.posts || []).some((post) =>
      String(post.localId ?? post.id ?? post._id) === String(localId)
    )) {
      store.updateGroup({
        ...group,
        posts: [...(group.posts || []), {
          ...payload,
          id: localId,
          localId,
          author: payload.author || 'You',
          time: 'Just now',
          status: item.status === 'failed' ? 'failed' : 'pending',
          error: item.status === 'failed' ? item.error : undefined,
          localOnly: true
        }],
        localChangesPending: true
      })
    } else if (group) {
      store.setGroupPostSyncStatus(payload.groupId, localId, item.status || 'pending', item.error)
    }
  } else if (item.type === 'CREATE_REPLY') {
    const store = useDiscussionStore.getState()
    const existingReply = store.localReplies.find((reply) => String(reply.localId) === String(localId))
    if (existingReply?.status === 'synced') return
    if (!existingReply) {
      store.addLocalReply({ ...payload, localId, status: 'pending' })
    }
  }
}

const updateEntityStatus = (item, status, error) => {
  const { localId, discussionId } = item.payload
  if (['CREATE_COURSE', 'ENROLL_COURSE'].includes(item.type)) {
    useCourseStore.getState().setCourseSyncStatus(localId, status)
  } else if (item.type === 'CREATE_DISCUSSION') {
    useDiscussionStore.getState().setPostSyncStatus(localId, status)
  } else if (item.type === 'CREATE_GROUP') {
    useGroupStore.getState().setGroupSyncStatus(localId, status)
  } else if (item.type === 'CREATE_GROUP_POST') {
    useGroupStore.getState().setGroupPostSyncStatus(item.payload.groupId, localId, status, error)
  } else if (item.type === 'JOIN_GROUP') {
    useGroupStore.getState().setGroupMembershipSyncStatus(
      item.payload.groupId,
      localId,
      item.payload.userId,
      status,
      error
    )
  } else if (item.type === 'CREATE_REPLY') {
    useDiscussionStore.getState().setReplySyncStatus(discussionId, localId, status)
  }
}

const applySyncResult = (item, record, replies) => {
  const { localId, ...payload } = item.payload
  if (item.type === 'CREATE_COURSE') {
    useCourseStore.getState().updateSyncedCourse(localId, {
      ...payload,
      ...record,
      id: getRecordId(record, localId)
    })
  } else if (item.type === 'ENROLL_COURSE') {
    useCourseStore.getState().updateSyncedCourse(localId, {
      ...(payload.course || {}),
      ...record,
      id: getRecordId(record, payload.courseId ?? localId)
    })
  } else if (item.type === 'CREATE_DISCUSSION') {
    const serverId = getRecordId(record, localId)
    useDiscussionStore.getState().updateSyncedPost(localId, { ...payload, ...record, id: serverId })
    if (String(serverId) !== String(localId)) replaceDiscussionIdInReplyQueue(localId, serverId)
  } else if (item.type === 'CREATE_GROUP') {
    const serverGroup = {
      ...payload,
      ...record,
      id: getRecordId(record, localId)
    }
    useGroupStore.getState().updateSyncedGroup(localId, serverGroup)
    replaceLocalGroupIdInJoinQueue(localId, serverGroup.id)
  } else if (item.type === 'JOIN_GROUP') {
    useGroupStore.getState().applySyncedGroupMembership(
      payload.groupId,
      localId,
      payload.userId,
      record
    )
  } else if (item.type === 'CREATE_GROUP_POST') {
    useGroupStore.getState().replaceSyncedGroupPost(payload.groupId, localId, {
      ...payload,
      ...record,
      id: getRecordId(record, localId),
      status: 'synced',
      localOnly: false
    })
  } else if (item.type === 'CREATE_REPLY') {
    const canonicalReply = {
      ...payload,
      ...record,
      localId,
      id: getRecordId(record, localId),
      status: 'synced'
    }
    useDiscussionStore.getState().replaceLocalReplyWithServer(
      payload.discussionId,
      localId,
      canonicalReply,
      Array.isArray(replies) ? replies : []
    )
  }
}

const useSyncStore = create((set, get) => ({
  isSyncing: false,
  lastSynced: null,
  queue: readSyncQueue(),

  refreshQueue: () => set({ queue: readSyncQueue() }),
  clearQueue: () => {
    syncRunId += 1
    clearSyncQueue()
    set({ queue: [], isSyncing: false, lastSynced: null })
  },
  restoreQueuedItems: () => readSyncQueue()
    .filter((item) => ['pending', 'failed', 'syncing'].includes(item.status))
    .forEach(restoreQueuedItem),

  enqueue: (type, payload, localId) => {
    const item = enqueueSyncItem(type, payload, localId)
    set({ queue: readSyncQueue() })
    return item
  },

  getPendingItems: () => get().queue
    .filter((item) => item.status !== 'synced')
    .map((item) => ({
      ...item,
      label: {
        CREATE_COURSE: 'Course',
        ENROLL_COURSE: 'Course Enrollment',
        CREATE_DISCUSSION: 'Discussion',
        CREATE_REPLY: 'Reply',
        CREATE_GROUP: 'Study Group',
        JOIN_GROUP: 'Join Study Group',
        CREATE_GROUP_POST: 'Group Post'
      }[item.type],
      title: item.payload.course?.title || item.payload.course?.name || item.payload.title || item.payload.name || item.payload.content || 'Pending item'
    })),

  syncNow: async () => {
    if (get().isSyncing || (typeof navigator !== 'undefined' && !navigator.onLine)) return
    const currentRunId = ++syncRunId
    set({ isSyncing: true })
    try {
      const queuedItems = readSyncQueue()
        .filter((item) => ['pending', 'failed', 'syncing'].includes(item.status))
        .sort((first, second) => new Date(first.createdAt) - new Date(second.createdAt))

      for (const queuedItem of queuedItems) {
        if (currentRunId !== syncRunId) break
        if (typeof navigator !== 'undefined' && !navigator.onLine) break
        const item = readSyncQueue().find((candidate) => candidate.id === queuedItem.id)
        if (!item || !['pending', 'failed', 'syncing'].includes(item.status)) continue
        if (item.type === 'CREATE_REPLY') {
          const localReply = useDiscussionStore.getState().localReplies.find((reply) =>
            String(reply.localId) === String(item.payload.localId)
          )
          if (localReply?.status === 'synced') {
            removeSyncItem(item.id)
            set({ queue: readSyncQueue() })
            continue
          }
        }
        if (item.type === 'CREATE_GROUP_POST') {
          if (useGroupStore.getState().hasSyncedGroupPost(item.payload.groupId, item.payload.localId)) {
            removeSyncItem(item.id)
            set({ queue: readSyncQueue() })
            continue
          }
        }

        updateSyncItem(item.id, { status: 'syncing', error: undefined })
        set({ queue: readSyncQueue() })
        updateEntityStatus(item, 'syncing')

        let result
        try {
          result = await sendSyncItem(item)
        } catch (error) {
          if (currentRunId !== syncRunId) break
          console.error('Sync failed', {
            type: item.type,
            localId: item.payload.localId,
            status: error?.response?.status,
            responseData: error?.response?.data,
            url: getRequestUrl(error),
            requestPayload: getRequestPayload(item, error),
            message: error?.response?.data?.message || error?.response?.data?.error || error?.message
          })
          const networkFailure = isNetworkFailure(error)
          const status = networkFailure ? 'pending' : error?.response ? 'failed' : 'pending'
          const errorMessage = error?.response?.data?.message || error?.response?.data?.error || error?.message || 'Unable to sync this item.'
          updateSyncItem(item.id, {
            status,
            error: errorMessage
          })
          updateEntityStatus(item, status, errorMessage)
          set({ queue: readSyncQueue() })
          if (networkFailure) break
          continue
        }

        if (currentRunId !== syncRunId) break
        try {
          applySyncResult(item, result.record || {}, result.replies)
        } catch (error) {
          console.error('Sync succeeded but local update failed', {
            type: item.type,
            localId: item.payload.localId,
            status: error?.response?.status,
            responseData: error?.response?.data,
            url: getRequestUrl(error),
            requestPayload: getRequestPayload(item, error),
            message: error?.message
          })
        }
        removeSyncItem(item.id)
        updateEntityStatus(item, 'synced')
        set({ queue: readSyncQueue() })
      }
      if (currentRunId === syncRunId) set({ lastSynced: new Date().toLocaleTimeString() })
    } finally {
      if (currentRunId === syncRunId) set({ isSyncing: false, queue: readSyncQueue() })
    }
  },

  syncAll: () => get().syncNow()
}))

if (typeof window !== 'undefined') {
  window.addEventListener('sync-queue-updated', () => {
    useSyncStore.getState().refreshQueue()
  })
  window.addEventListener('storage', (event) => {
    if (event.key === 'collablearn-sync-queue') useSyncStore.getState().refreshQueue()
  })
}

export default useSyncStore