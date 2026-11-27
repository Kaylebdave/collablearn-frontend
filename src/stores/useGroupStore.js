import { create } from 'zustand'

const getGroupId = (group) => group.id ?? group._id
const GROUP_POST_CACHE_PREFIX = 'collablearn-group-posts:'

const getSavedUserId = () => {
  if (typeof localStorage === 'undefined') return null
  try {
    const user = JSON.parse(localStorage.getItem('collablearn_user') || 'null')
    return user?.id ?? user?.userId ?? user?.email ?? null
  } catch {
    return null
  }
}

let postCacheUserId = getSavedUserId()

const getPostKeys = (post) => [post.localId, post.id, post._id]
  .filter((key) => key != null)
  .map(String)

const getMemberIdentity = (member) => {
  if (typeof member === 'string') return { ids: [], name: member.trim().toLowerCase() }
  return {
    ids: [member?.userId, member?.user?.id, member?.user?._id, member?.id, member?._id]
      .filter((id) => id != null)
      .map(String),
    name: String(member?.name ?? member?.user?.name ?? '').trim().toLowerCase()
  }
}

const mergeGroupMembers = (...memberLists) => memberLists.reduce((merged, members) => {
  if (!Array.isArray(members)) return merged
  members.forEach((member) => {
    const identity = getMemberIdentity(member)
    const index = merged.findIndex((candidate) => {
      const candidateIdentity = getMemberIdentity(candidate)
      const sameId = identity.ids.some((id) => candidateIdentity.ids.includes(id))
      const sameNameWithoutBothIds = (!identity.ids.length || !candidateIdentity.ids.length) &&
        identity.name && identity.name === candidateIdentity.name
      return sameId || sameNameWithoutBothIds
    })
    if (index < 0) merged.push(member)
    else merged[index] = typeof member === 'object' && typeof merged[index] === 'object'
      ? { ...merged[index], ...member }
      : member
  })
  return merged
}, [])

export const mergeGroupPosts = (...postLists) => postLists.reduce((merged, posts) => {
  const postList = Array.isArray(posts) ? posts : []
  postList.forEach((post) => {
    const keys = getPostKeys(post)
    const existingIndex = merged.findIndex((candidate) =>
      getPostKeys(candidate).some((key) => keys.includes(key))
    )
    if (existingIndex < 0) {
      merged.push(post)
    } else {
      const existing = merged[existingIndex]
      const combined = { ...existing, ...post }
      if (existing.status === 'synced' || post.status === 'synced') combined.status = 'synced'
      if (combined.status === 'synced') delete combined.error
      merged[existingIndex] = combined
    }
  })
  return merged
}, [])

const readCachedGroupPosts = () => {
  if (typeof localStorage === 'undefined' || postCacheUserId == null) return []
  try {
    const cached = JSON.parse(localStorage.getItem(`${GROUP_POST_CACHE_PREFIX}${postCacheUserId}`) || '[]')
    return Array.isArray(cached) ? cached : []
  } catch {
    return []
  }
}

const writeCachedGroupPosts = (posts) => {
  if (typeof localStorage === 'undefined' || postCacheUserId == null) return
  try {
    localStorage.setItem(`${GROUP_POST_CACHE_PREFIX}${postCacheUserId}`, JSON.stringify(posts))
  } catch {
    // Keep in-memory posting functional if browser storage is unavailable.
  }
}

const cacheGroupPost = (groupId, post) => {
  if (postCacheUserId == null || post.localId == null) return
  const cached = readCachedGroupPosts()
  const existingIndex = cached.findIndex((entry) =>
    String(entry.groupId) === String(groupId) && getPostKeys(entry.post).some((key) => getPostKeys(post).includes(key))
  )
  const entry = { groupId, post }
  if (existingIndex < 0) cached.push(entry)
  else cached[existingIndex] = { ...cached[existingIndex], ...entry }
  writeCachedGroupPosts(cached)
}

const cacheGroupPosts = (groupId, posts) => {
  const postList = Array.isArray(posts) ? posts : []
  postList.forEach((post) => cacheGroupPost(groupId, post))
}

const getCachedPostsForGroup = (groupId) => readCachedGroupPosts()
  .filter((entry) => String(entry.groupId) === String(groupId))
  .map((entry) => entry.post)

const sameGroup = (first, second) => {
  const firstId = getGroupId(first)
  const secondId = getGroupId(second)
  const sameId = firstId != null && secondId != null && String(firstId) === String(secondId)
  const sameLocalId = first.localId != null && second.localId != null && String(first.localId) === String(second.localId)
  return sameId || sameLocalId
}

const uniqueGroups = (groups) => groups.reduce((unique, group) => {
  const normalizedGroup = { ...group, id: getGroupId(group) }
  const existingIndex = unique.findIndex((candidate) => sameGroup(candidate, normalizedGroup))
  if (existingIndex < 0) return [...unique, normalizedGroup]
  return unique.map((candidate, index) => index === existingIndex
    ? { ...candidate, ...normalizedGroup }
    : candidate)
}, [])

const mergePendingItems = (existingItems = [], incomingItems = []) => {
  const merged = Array.isArray(incomingItems) ? [...incomingItems] : []
  existingItems
    .filter((item) => item.status === 'pending')
    .forEach((localItem) => {
      const localId = localItem.id ?? localItem._id
      const existingIndex = localId == null ? -1 : merged.findIndex((item) =>
        String(item.id ?? item._id) === String(localId)
      )
      if (existingIndex < 0) {
        merged.push(localItem)
      } else {
        merged[existingIndex] = { ...merged[existingIndex], ...localItem }
      }
    })
  return merged
}

const hasPendingGroupChanges = (group) => Boolean(
  group.membersPending ||
  group.members?.some((member) => ['pending', 'syncing', 'failed'].includes(member?.status)) ||
  group.resources?.some((item) => ['pending', 'syncing', 'failed'].includes(item.status)) ||
  group.posts?.some((item) => ['pending', 'syncing', 'failed'].includes(item.status))
)

const useGroupStore = create((set) => ({
  groups: [],

  resetGroups: () => set({ groups: [] }),

  setPostCacheUser: (userId) => {
    postCacheUserId = userId == null ? null : String(userId)
    set((state) => ({
      groups: state.groups.map((group) => ({
        ...group,
        posts: mergeGroupPosts(group.posts, getCachedPostsForGroup(getGroupId(group)))
      }))
    }))
  },

  hasSyncedGroupPost: (groupId, localId) => {
    const group = useGroupStore.getState().groups.find((candidate) =>
      String(candidate.id ?? candidate._id) === String(groupId)
    )
    const cachedPosts = getCachedPostsForGroup(groupId)
    return [...(group?.posts || []), ...cachedPosts].some((post) =>
      post.status === 'synced' && getPostKeys(post).includes(String(localId))
    )
  },

  setGroups: (groups) => set((state) => {
    const normalizedGroups = groups.map((group) => ({ ...group, id: group.id ?? group._id }))
    const remoteIds = new Set(normalizedGroups.map((group) => String(group.id)))
    const pendingGroups = state.groups.filter((group) => group.status !== 'synced' && !remoteIds.has(String(group.id)))
    return {
      groups: uniqueGroups([
        ...normalizedGroups.map((group) => {
          const existing = state.groups.find((candidate) => String(getGroupId(candidate)) === String(group.id))
          const pendingMembers = (existing?.members || []).filter((member) =>
            ['pending', 'syncing', 'failed'].includes(member?.status)
          )
          return {
            ...existing,
            ...group,
            status: 'synced',
            localOnly: false,
            members: mergeGroupMembers(group.members, pendingMembers),
            membersPending: pendingMembers.length > 0,
            localChangesPending: pendingMembers.length > 0 || existing?.localChangesPending,
            posts: mergeGroupPosts(
              group.posts,
              getCachedPostsForGroup(group.id),
              existing?.posts
            )
          }
        }),
        ...pendingGroups
      ])
    }
  }),

  upsertGroup: (groupData) => set((state) => {
    const normalizedGroup = { ...groupData, id: groupData.id ?? groupData._id }
    const existingIndex = state.groups.findIndex((group) => String(getGroupId(group)) === String(normalizedGroup.id))
    const existing = existingIndex < 0 ? null : state.groups[existingIndex]
    const mergedGroup = {
      ...existing,
      ...normalizedGroup,
      members: normalizedGroup.membersPending
        ? normalizedGroup.members ?? existing?.members ?? []
        : existing?.membersPending ? existing.members : normalizedGroup.members ?? existing?.members ?? [],
      membersPending: normalizedGroup.membersPending ?? existing?.membersPending,
      resources: mergePendingItems(existing?.resources, normalizedGroup.resources),
      posts: mergeGroupPosts(
        normalizedGroup.posts,
        getCachedPostsForGroup(normalizedGroup.id),
        existing?.posts
      )
    }
    const groups = existingIndex < 0
      ? [mergedGroup, ...state.groups]
      : state.groups.map((group, index) => index === existingIndex ? mergedGroup : group)
    mergedGroup.posts.forEach((post) => cacheGroupPost(mergedGroup.id, post))
    return { groups: uniqueGroups(groups) }
  }),

  updateGroup: (updatedGroup) => set((state) => {
    const normalizedGroup = { ...updatedGroup, id: updatedGroup.id ?? updatedGroup._id }
    return {
      groups: state.groups.map((group) => {
        if (String(group.id ?? group._id) !== String(normalizedGroup.id)) return group
        return {
          ...group,
          ...normalizedGroup,
          members: normalizedGroup.membersPending
            ? normalizedGroup.members ?? group.members ?? []
            : group.membersPending ? group.members : normalizedGroup.members ?? group.members ?? [],
          membersPending: normalizedGroup.membersPending ?? group.membersPending,
          resources: mergePendingItems(group.resources, normalizedGroup.resources),
          posts: mergeGroupPosts(
            normalizedGroup.posts,
            getCachedPostsForGroup(normalizedGroup.id),
            group.posts
          )
        }
      }).map((group) => {
        cacheGroupPosts(group.id, group.posts)
        return group
      })
    }
  }),

  replaceSyncedGroupPost: (groupId, localId, serverPost) => {
    const serverId = serverPost.id ?? serverPost._id ?? localId
    const cachedPost = {
      ...serverPost,
      id: serverId,
      localId,
      status: 'synced',
      localOnly: false
    }
    cacheGroupPost(groupId, cachedPost)
    set((state) => ({
      groups: state.groups.map((group) => {
        if (String(group.id ?? group._id) !== String(groupId)) return group
        const posts = Array.isArray(group.posts) ? group.posts : []
        const localIndex = posts.findIndex((post) => getPostKeys(post).includes(String(localId)))
        const localPost = localIndex < 0 ? {} : posts[localIndex]
        const syncedPost = { ...localPost, ...cachedPost }
          syncedPost.error = undefined
        const nextPosts = posts.filter((post) => {
          const keys = getPostKeys(post)
          return !keys.includes(String(localId)) && !keys.includes(String(serverId))
        })
        nextPosts.splice(Math.min(localIndex < 0 ? nextPosts.length : localIndex, nextPosts.length), 0, syncedPost)
        const nextGroup = { ...group, posts: nextPosts }
        return { ...nextGroup, localChangesPending: hasPendingGroupChanges(nextGroup) }
      })
    }))
  },

  setGroupPostSyncStatus: (groupId, localId, status, error) => set((state) => ({
    groups: state.groups.map((group) => {
      if (String(group.id ?? group._id) !== String(groupId)) return group
      const posts = (group.posts || []).map((post) =>
        String(post.localId ?? post.id ?? post._id) === String(localId)
          ? { ...post, status, error: error || undefined }
          : post
      )
      const updatedPost = posts.find((post) => String(post.localId ?? post.id ?? post._id) === String(localId))
      if (updatedPost) cacheGroupPost(groupId, updatedPost)
      const nextGroup = { ...group, posts }
      return { ...nextGroup, localChangesPending: status === 'synced' ? hasPendingGroupChanges(nextGroup) : true }
    })
  })),

  addGroup: (groupData, isOnline) => {
    const id = groupData.id ?? groupData._id ?? groupData.localId ?? Date.now()
    const newGroup = {
      ...groupData,
      id,
      localId: groupData.localId ?? id,
      members: groupData.members || [],
      resources: groupData.resources || [],
      status: isOnline ? 'synced' : 'pending',
      localOnly: true
    }

    set((state) => ({ groups: uniqueGroups([newGroup, ...state.groups]) }))
    return newGroup
  },

  updateSyncedGroup: (localId, backendGroup) => set((state) => {
    const serverId = backendGroup.id ?? backendGroup._id ?? localId
    const existing = state.groups.find((group) =>
      String(group.localId ?? group.id) === String(localId) || String(getGroupId(group)) === String(serverId)
    )
    const members = mergeGroupMembers(existing?.members, backendGroup.members)
    const syncedGroup = {
      ...existing,
      ...backendGroup,
      id: serverId,
      localId,
      members,
      membersPending: false,
      status: 'synced',
      localOnly: false,
      localChangesPending: hasPendingGroupChanges({ ...existing, ...backendGroup, members })
    }
    return {
      groups: uniqueGroups([syncedGroup, ...state.groups.filter((group) => group !== existing)])
    }
  }),

  setGroupSyncStatus: (localId, status) => set((state) => ({
    groups: state.groups.map((group) => String(group.id) === String(localId)
      ? {
          ...group,
          status,
          localChangesPending: status === 'synced' ? hasPendingGroupChanges(group) : true
        }
      : group)
  })),

  setGroupMembershipSyncStatus: (groupId, localId, userId, status, error) => set((state) => ({
    groups: state.groups.map((group) => {
      if (String(getGroupId(group)) !== String(groupId)) return group
      const members = (group.members || []).map((member) => {
        const matchesLocalId = String(member?.localId) === String(localId)
        const matchesUser = userId != null && String(member?.userId ?? member?.id ?? member?._id) === String(userId)
        if (!matchesLocalId && !matchesUser) return member
        if (status === 'synced') {
          const syncedMember = { ...member }
          delete syncedMember.localId
          delete syncedMember.status
          delete syncedMember.error
          return syncedMember
        }
        return { ...member, status, error: error || undefined }
      })
      const nextGroup = { ...group, members, membersPending: status !== 'synced' }
      return { ...nextGroup, localChangesPending: status === 'synced' ? hasPendingGroupChanges(nextGroup) : true }
    })
  })),

  applySyncedGroupMembership: (groupId, localId, userId, serverGroup) => set((state) => ({
    groups: state.groups.map((group) => {
      if (String(getGroupId(group)) !== String(groupId)) return group
      const members = mergeGroupMembers(group.members, serverGroup?.members).map((member) => {
        const matchesLocalId = String(member?.localId) === String(localId)
        const matchesUser = userId != null && String(member?.userId ?? member?.id ?? member?._id) === String(userId)
        if (!matchesLocalId && !matchesUser) return member
        const syncedMember = { ...member }
        delete syncedMember.localId
        delete syncedMember.status
        delete syncedMember.error
        return syncedMember
      })
      const nextGroup = {
        ...group,
        ...(serverGroup && typeof serverGroup === 'object' ? serverGroup : {}),
        id: serverGroup?.id ?? serverGroup?._id ?? group.id,
        members,
        membersPending: false
      }
      return { ...nextGroup, localChangesPending: hasPendingGroupChanges(nextGroup) }
    })
  })),
}))

export default useGroupStore