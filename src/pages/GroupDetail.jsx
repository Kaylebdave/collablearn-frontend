import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  Clock,
  CloudOff,
  Download,
  FileText,
  Link as LinkIcon,
  Send,
  Upload,
  UserMinus,
  UserPlus,
  Users
} from 'lucide-react'
import { createGroupPost, getGroupById } from '../api/groups'
import useAuthStore from '../stores/useAuthStore'
import useConnectivityStore from '../stores/useConnectivityStore'
import useGroupStore, { mergeGroupPosts } from '../stores/useGroupStore'
import useSyncStore from '../stores/useSyncStore'
import { isNetworkFailure } from '../services/syncEngine'
import './GroupDetail.css'

const getGroup = (response) => response?.group || response?.data?.group || response?.data || response
const getGroupPost = (response) => response?.post || response?.groupPost || response?.data?.post || response?.data?.groupPost || response?.data || response

const getErrorMessage = (requestError, fallback) => {
  const responseData = requestError?.response?.data
  if (typeof responseData === 'string') return responseData
  return responseData?.message || responseData?.error || requestError?.message || fallback
}

const getMember = (member, index) => {
  if (typeof member === 'string') return { id: `${member}-${index}`, name: member, role: 'Member' }
  if (!member || typeof member !== 'object') return null
  return {
    id: member.id || member._id || `${member.name || 'member'}-${index}`,
    userId: member.userId ?? member.user?.id ?? member.user?._id,
    localId: member.localId,
    name: member.name || member.email || 'Unknown member',
    role: member.role || 'Member',
    status: member.status
  }
}

const getInitials = (name) => name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase() || 'U'
const getMembers = (group) => (Array.isArray(group.members) ? group.members : []).map(getMember).filter(Boolean)
const getLocalId = (prefix) => `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`

function GroupDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const user = useAuthStore((state) => state.user)
  const connectivityOnline = useConnectivityStore((state) => state.isOnline)
  const isOnline = connectivityOnline || (typeof navigator !== 'undefined' && navigator.onLine)
  const groups = useGroupStore((state) => state.groups) || []
  const updateGroup = useGroupStore((state) => state.updateGroup)
  const upsertGroup = useGroupStore((state) => state.upsertGroup)
  const replaceSyncedGroupPost = useGroupStore((state) => state.replaceSyncedGroupPost)
  const setGroupMembershipSyncStatus = useGroupStore((state) => state.setGroupMembershipSyncStatus)
  const enqueue = useSyncStore((state) => state.enqueue)
  const syncNow = useSyncStore((state) => state.syncNow)
  const queue = useSyncStore((state) => state.queue)
  const restoreQueuedItems = useSyncStore((state) => state.restoreQueuedItems)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [postText, setPostText] = useState('')
  const [isPosting, setIsPosting] = useState(false)
  const [isJoining, setIsJoining] = useState(false)
  const [resourceTitle, setResourceTitle] = useState('')
  const [resourceFile, setResourceFile] = useState(null)
  const [showResourceForm, setShowResourceForm] = useState(false)
  const group = groups.find((item) => String(item.id) === String(id))
  const members = group ? getMembers(group) : []
  const currentUserName = user?.name?.trim() || ''
  const currentUserId = user?.id == null ? null : String(user.id)
  const isMember = members.some((member) =>
    (currentUserId != null && String(member.userId ?? member.id) === currentUserId) ||
    member.name.toLowerCase() === currentUserName.toLowerCase()
  )
  const isJoinPending = queue.some((item) =>
    item.type === 'JOIN_GROUP' && String(item.payload.groupId) === String(id) &&
    String(item.payload.userId) === String(user?.id) && item.status !== 'synced'
  ) || members.some((member) => member.status === 'pending' && currentUserId != null &&
    String(member.userId ?? member.id) === currentUserId)
  const resources = group && Array.isArray(group.resources) ? group.resources : []
  const posts = mergeGroupPosts(group?.posts)
  const hasQueuedGroupPosts = queue.some((item) =>
    item.type === 'CREATE_GROUP_POST' && String(item.payload.groupId) === String(id) && item.status !== 'synced'
  )
  const memberCount = members.length || Number(group?.membersCount ?? group?.memberCount) || 0
  const resourceCount = resources.length || Number(group?.resourcesCount) || 0

  useEffect(() => {
    if (!isOnline) return
    let active = true
    Promise.resolve().then(() => {
      if (!active) return null
      setLoading(true)
      setError('')
      return getGroupById(id)
        .then((response) => {
          const remoteGroup = getGroup(response)
          if (!remoteGroup || typeof remoteGroup !== 'object') throw new Error('Invalid group response')
          if (active) {
            upsertGroup(remoteGroup)
            restoreQueuedItems()
          }
        })
        .catch((requestError) => {
          console.warn('Failed to load group details', {
            status: requestError?.response?.status,
            message: getErrorMessage(requestError, 'Request failed')
          })
          if (active) setError(getErrorMessage(requestError, 'Unable to load this group.'))
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    })
    return () => { active = false }
  }, [id, isOnline, restoreQueuedItems, upsertGroup])

  const updateLocalGroup = (changes) => {
    if (!group) return
    updateGroup({
      ...group,
      ...changes,
      ...(Object.hasOwn(changes, 'members') ? { membersPending: true } : {}),
      localChangesPending: true
    })
  }

  const handleMembership = async () => {
    if (!currentUserName) {
      setError('Sign in with a name before joining this group.')
      return
    }
    if (isJoining || isJoinPending) return
    if (isMember) {
      updateLocalGroup({ members: members.filter((member) =>
        String(member.userId ?? member.id) !== String(user?.id) && member.name.toLowerCase() !== currentUserName.toLowerCase()
      ) })
      return
    }
    if (user?.id == null) {
      setError('Sign in before joining this group.')
      return
    }
    setError('')
    setIsJoining(true)
    const localId = getLocalId('local-join')
    updateLocalGroup({
      members: [...members, {
        id: user.id,
        userId: user.id,
        localId,
        name: currentUserName,
        role: 'Member',
        status: 'pending'
      }]
    })
    try {
      enqueue('JOIN_GROUP', { groupId: id, userId: user.id }, localId)
      if (isOnline) await syncNow()
    } catch (queueError) {
      const message = getErrorMessage(queueError, 'Unable to save this join request for sync.')
      setGroupMembershipSyncStatus(id, localId, user.id, 'failed', message)
      setError(message)
    } finally {
      setIsJoining(false)
    }
  }

  const handleResourceUpload = (event) => {
    event.preventDefault()
    if (!resourceTitle.trim() || !resourceFile) return
    const resource = {
      id: getLocalId('local-resource'),
      title: resourceTitle.trim(),
      size: `${Math.max(1, Math.round(resourceFile.size / 1024))} KB`,
      fileUrl: URL.createObjectURL(resourceFile),
      localOnly: true,
      status: 'pending'
    }
    updateLocalGroup({ resources: [...resources, resource] })
    setResourceTitle('')
    setResourceFile(null)
    setShowResourceForm(false)
    event.currentTarget.reset()
  }

  const handlePost = async (event) => {
    event.preventDefault()
    if (isPosting) return
    if (!currentUserName) {
      setError('Sign in with a name before posting.')
      return
    }
    if (!isMember) {
      setError('Join this group before posting.')
      return
    }
    if (!postText.trim()) return
    setError('')
    const localId = getLocalId('local-post')
    const content = postText.trim()
    const userId = user?.id
    const createdAt = new Date().toISOString()
    updateLocalGroup({
      posts: [...posts, { id: localId, localId, groupId: id, userId, content, author: currentUserName, createdAt, time: 'Just now', localOnly: true, status: 'pending' }]
    })
    setPostText('')
    setIsPosting(true)

    const payload = { groupId: id, content, userId, author: currentUserName, createdAt }
    try {
      if (!isOnline) {
        enqueue('CREATE_GROUP_POST', payload, localId)
        return
      }
      try {
        const response = await createGroupPost(id, payload)
        const serverPost = getGroupPost(response)
        replaceSyncedGroupPost(id, localId, {
          ...payload,
          ...(serverPost && typeof serverPost === 'object' ? serverPost : {}),
          id: serverPost?.id ?? serverPost?._id ?? localId
        })
      } catch (requestError) {
        if (isNetworkFailure(requestError)) {
          enqueue('CREATE_GROUP_POST', payload, localId)
          return
        }
        const message = getErrorMessage(requestError, 'Unable to send this group post.')
        useGroupStore.getState().setGroupPostSyncStatus(id, localId, 'failed', message)
        setError(message)
      }
    } catch (queueError) {
      const message = getErrorMessage(queueError, 'Unable to save this post for sync.')
      useGroupStore.getState().setGroupPostSyncStatus(id, localId, 'failed', message)
      setError(message)
    } finally {
      setIsPosting(false)
    }
  }

  if (isOnline && loading && !group) return <div className="group-detail-page"><div className="course-message">Loading group...</div></div>

  if (!group) return <div className="group-detail-page"><div className="not-found"><h2>Study Group not found</h2><p>{error || 'The requested group could not be loaded.'}</p><button onClick={() => navigate('/groups')}>Back to Groups</button></div></div>

  return (
    <div className="group-detail-page">
      <div className="detail-top"><button className="back-btn" onClick={() => navigate('/groups')} aria-label="Back to groups"><ArrowLeft size={20} /></button><h1>Study Group</h1></div>
      {!isOnline && <div className="offline-state"><CloudOff size={16} /><span>Offline mode. Local group updates stay visible on this device.</span></div>}
      {error && <div className="courses-message error">{error}</div>}

      <section className="group-hero">
        <div className="hero-icon"><Users size={28} /></div>
        <div className="hero-content">
          <div className="hero-top"><span className="group-course">{group.course || 'Course not specified'}</span>{['pending', 'syncing', 'failed'].includes(group.status) && <span className="pending-badge"><Clock size={12} />{group.status === 'pending' ? 'Pending sync' : group.status === 'syncing' ? 'Syncing' : 'Sync failed'}</span>}{hasQueuedGroupPosts && <span className="local-change-badge">Local changes</span>}</div>
          <h2>{group.name || 'Untitled group'}</h2>
          <div className="hero-stats"><span><Users size={14} />{memberCount} members</span><span><FileText size={14} />{resourceCount} resources</span></div>
        </div>
        <button className="join-btn hero-action" type="button" onClick={handleMembership} aria-pressed={isMember} disabled={isJoining || isJoinPending}>{isJoinPending ? <Clock size={16} /> : isMember ? <UserMinus size={16} /> : <UserPlus size={16} />}{isJoinPending ? 'Join pending' : isJoining ? 'Joining...' : isMember ? 'Leave group' : 'Join group'}</button>
      </section>

      <section className="detail-section description-section"><h3>About this group</h3><p>{group.description || 'No description available yet.'}</p></section>

      <section className="detail-section">
        <div className="section-header"><h3>Members</h3><div className="section-meta">{group.membersPending && <span className="local-change-badge">Membership pending</span>}<span className="section-count">{memberCount}</span></div></div>
        {members.length === 0 ? <div className="empty-resources">No members yet.</div> : <div className="members-list">{members.map((member) => <div key={member.id} className="member-item"><div className="member-avatar">{getInitials(member.name)}</div><div className="member-info"><h4>{member.name}</h4><span>{member.role}</span></div>{member.status === 'pending' && <span className="item-pending">Pending</span>}</div>)}</div>}
      </section>

      <section className="detail-section">
        <div className="section-header"><div><h3>Shared Resources</h3><p className="section-subtitle">Notes and files for the group</p></div><button className="section-action" type="button" onClick={() => setShowResourceForm((visible) => !visible)}><Upload size={15} />Upload</button></div>
        {showResourceForm && <form className="resource-form" onSubmit={handleResourceUpload}><label htmlFor="resource-title">Title</label><input id="resource-title" value={resourceTitle} onChange={(event) => setResourceTitle(event.target.value)} placeholder="Resource title" required /><label htmlFor="resource-file">File</label><input id="resource-file" type="file" onChange={(event) => setResourceFile(event.target.files?.[0] || null)} required /><p className="local-resource-note">Resource uploads are saved locally until a group upload endpoint is available.</p><button className="submit-btn" type="submit">Add resource</button></form>}
        {resources.length === 0 ? <div className="empty-resources">No resources shared yet. Upload the first one.</div> : <div className="resources-list">{resources.map((item, index) => <div key={item.id || `${item.title}-${index}`} className="resource-item"><div className="resource-icon"><FileText size={18} /></div><div className="resource-info"><h4>{item.title || 'Untitled resource'}</h4><p>{item.size || 'Size unavailable'}{item.status === 'pending' && ' · Pending'}</p></div>{item.fileUrl ? <a className="download-btn" href={item.fileUrl} target="_blank" rel="noreferrer" aria-label={`Open ${item.title || 'resource'}`}><LinkIcon size={16} /></a> : item.url ? <a className="download-btn" href={item.url} target="_blank" rel="noreferrer" aria-label={`Download ${item.title || 'resource'}`}><Download size={16} /></a> : <span className="resource-unavailable">Unavailable</span>}</div>)}</div>}
      </section>

      <section className="detail-section posts-section">
        <div className="section-header"><div><h3>Group Posts</h3><p className="section-subtitle">Keep the conversation moving</p></div><span className="section-count">{posts.length}</span></div>
        {posts.length === 0 ? <div className="empty-resources">No posts yet. Start the conversation.</div> : <div className="group-posts">{posts.map((post, index) => <article key={post.localId || post.id || post._id || index} className="group-post"><div className="post-avatar">{getInitials(post.author || 'User')}</div><div className="post-content"><div className="post-heading"><strong>{post.author || 'Unknown member'}</strong><span>{post.time || 'Recently'}{post.status === 'pending' && ' · Pending'}{post.status === 'failed' && ' · Failed'}</span></div><p>{post.content || 'No content.'}</p>{post.error && <p className="post-error">{post.error}</p>}</div></article>)}</div>}
        <form className="post-form" onSubmit={handlePost}><input value={postText} onChange={(event) => setPostText(event.target.value)} placeholder={isMember ? 'Write a group post...' : 'Join the group to post'} aria-label="Write a group post" disabled={!isMember || isPosting} /><button type="submit" aria-label="Send group post" disabled={!isMember || isPosting || !postText.trim()}><Send size={17} /></button></form>
      </section>
    </div>
  )
}

export default GroupDetail
