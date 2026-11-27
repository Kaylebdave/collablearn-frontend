import { createCourse, enrollInCourse } from '../api/courses'
import { createDiscussion, createDiscussionReply } from '../api/discussions'
import { createGroup, createGroupPost, getGroupById, joinGroup } from '../api/groups'
import { extractCreatedReply } from '../utils/discussionReplies'

const unwrapResponse = (response, entity) =>
  response?.[entity] || response?.data?.[entity] || response?.data || response

export const getRecordId = (record, fallbackId) => record?.id ?? record?._id ?? fallbackId

export const sendSyncItem = async (item) => {
  const { localId, ...payload } = item.payload

  switch (item.type) {
    case 'CREATE_REPLY': {
      const response = await createDiscussionReply(payload.discussionId, {
        content: payload.content,
        author: payload.author,
        userId: payload.userId
      })
      const { record, replies } = extractCreatedReply(response, { ...payload, localId })
      return {
        record,
        replies,
        localId
      }
    }
    case 'CREATE_COURSE': {
      const userId = payload.userId ?? payload.tutorId
      const response = await createCourse({ ...payload, userId }, userId)
      return { record: unwrapResponse(response, 'course'), localId }
    }
    case 'ENROLL_COURSE': {
      const response = await enrollInCourse(payload.courseId, payload.userId)
      return { record: unwrapResponse(response, 'course'), localId }
    }
    case 'CREATE_DISCUSSION': {
      const response = await createDiscussion({
        courseId: payload.courseId,
        title: payload.title,
        content: payload.content,
        userId: payload.userId
      })
      return { record: unwrapResponse(response, 'discussion'), localId }
    }
    case 'CREATE_GROUP': {
      const response = await createGroup(payload)
      return { record: unwrapResponse(response, 'group'), localId }
    }
    case 'JOIN_GROUP': {
      const response = await joinGroup(payload.groupId, { userId: payload.userId })
      let record = unwrapResponse(response, 'group')
      try {
        const detail = await getGroupById(payload.groupId)
        record = unwrapResponse(detail, 'group')
      } catch {
        // The join is already accepted; keep the response and reconcile on the next detail load.
      }
      return { record, localId }
    }
    case 'CREATE_GROUP_POST': {
      const response = await createGroupPost(payload.groupId, {
        content: payload.content,
        userId: payload.userId
      })
      const record = response?.post || response?.groupPost || response?.data?.post || response?.data?.groupPost || response?.data || response
      return { record, localId }
    }
    default:
      throw new Error(`Unsupported sync item type: ${item.type}`)
  }
}

export const isNetworkFailure = (error) => {
  if (error?.response) return false
  const networkErrorCodes = [
    'ERR_NETWORK',
    'ERR_NAME_NOT_RESOLVED',
    'ERR_INTERNET_DISCONNECTED',
    'ECONNABORTED',
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ETIMEDOUT'
  ]
  return networkErrorCodes.includes(error?.code) ||
    /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|failed to fetch|network error|fetch failed|name not resolved/i.test(error?.message || '') ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
}
