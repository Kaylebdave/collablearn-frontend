import api from './axios'

const request = (method, url, data) =>
  api({ method, url, data }).then((response) => response.data)

export const getGroups = () => request('get', '/groups')

export const getGroupById = (id) => request('get', `/groups/${id}`)

export const createGroup = (data) =>
  api.post('/groups', {
    name: data.name,
    course: data.course,
    description: data.description,
    userId: data.userId
  }, {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': data.userId
    }
  }).then((response) => response.data)

export const joinGroup = (groupId, data) =>
  api.post(`/groups/${groupId}/join`, { userId: data.userId }, {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': data.userId
    }
  }).then((response) => response.data)

export const createGroupPost = (groupId, data) =>
  api.post(`/groups/${groupId}/posts`, {
    content: data.content,
    userId: data.userId
  }, {
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': data.userId
    }
  }).then((response) => response.data)