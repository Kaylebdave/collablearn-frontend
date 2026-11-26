const getServerId = (reply) => {
  const id = reply?.id ?? reply?._id
  if (id == null || (reply?.localId != null && String(id) === String(reply.localId))) return null
  return id
}

const getAuthorKey = (author) => {
  const name = typeof author === 'string'
    ? author
    : author?.name || author?.fullName || author?.username || author?.id || author?._id
  return typeof name === 'string' ? name.trim().toLowerCase() : ''
}

const isSameContentReply = (first, second, discussionId) => {
  const firstDiscussionId = first.discussionId ?? first.postId ?? discussionId
  const secondDiscussionId = second.discussionId ?? second.postId ?? discussionId
  if (firstDiscussionId != null && secondDiscussionId != null && String(firstDiscussionId) !== String(secondDiscussionId)) return false

  const firstAuthor = getAuthorKey(first.author)
  const secondAuthor = getAuthorKey(second.author)
  const firstContent = typeof first.content === 'string' ? first.content.trim() : ''
  const secondContent = typeof second.content === 'string' ? second.content.trim() : ''
  return Boolean(firstAuthor && firstAuthor === secondAuthor && firstContent && firstContent === secondContent)
}

const findDuplicateIndex = (replies, reply, discussionId) => replies.findIndex((candidate) => {
  const candidateServerId = getServerId(candidate)
  const replyServerId = getServerId(reply)
  if (candidateServerId != null && replyServerId != null) {
    return String(candidateServerId) === String(replyServerId)
  }

  if (candidate.localId != null && reply.localId != null && String(candidate.localId) === String(reply.localId)) {
    return true
  }

  return isSameContentReply(candidate, reply, discussionId)
})

const mergeDuplicate = (existing, incoming) => {
  const preferred = getServerId(incoming) != null
    ? incoming
    : getServerId(existing) != null ? existing : incoming
  const merged = { ...existing, ...incoming, ...preferred }
  const localId = existing.localId ?? incoming.localId
  if (localId != null) merged.localId = localId
  const serverId = getServerId(preferred)
  if (serverId != null) {
    merged.id = serverId
    merged.status = preferred.status || 'synced'
  }
  return merged
}

export const dedupeReplies = (replies, discussionId) => (Array.isArray(replies) ? replies : [])
  .filter((reply) => reply && typeof reply === 'object')
  .reduce((unique, reply) => {
    const duplicateIndex = findDuplicateIndex(unique, reply, discussionId)
    if (duplicateIndex < 0) return [...unique, reply]
    return unique.map((candidate, index) => index === duplicateIndex
      ? mergeDuplicate(candidate, reply)
      : candidate)
  }, [])

export const extractCreatedReply = (response, fallback) => {
  const data = response?.data ?? response
  const nestedData = data?.data ?? data
  const replies = Array.isArray(data?.replies)
    ? data.replies
    : Array.isArray(nestedData?.replies) ? nestedData.replies : null
  const explicitReply = data?.reply || nestedData?.reply
  const matchingReply = replies?.filter((reply) =>
    isSameContentReply(reply, fallback, fallback.discussionId)
  ).at(-1)
  const record = explicitReply || matchingReply || (nestedData?.id || nestedData?._id ? nestedData : {})
  const serverId = record.id ?? record._id

  return {
    record: {
      ...fallback,
      ...record,
      ...(serverId == null ? {} : { id: serverId }),
      discussionId: fallback.discussionId,
      localId: fallback.localId
    },
    replies
  }
}