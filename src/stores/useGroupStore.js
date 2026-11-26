import { create } from 'zustand'

const getGroupId = (group) => group.id ?? group._id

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

const useGroupStore = create((set) => ({
  groups: [],

  resetGroups: () => set({ groups: [] }),

  setGroups: (groups) => set((state) => {
    const normalizedGroups = groups.map((group) => ({ ...group, id: group.id ?? group._id }))
    const remoteIds = new Set(normalizedGroups.map((group) => String(group.id)))
    const pendingGroups = state.groups.filter((group) => group.status !== 'synced' && !remoteIds.has(String(group.id)))
    return {
      groups: uniqueGroups([
        ...normalizedGroups.map((group) => ({ ...group, status: 'synced', localOnly: false })),
        ...pendingGroups
      ])
    }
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
          posts: mergePendingItems(group.posts, normalizedGroup.posts)
        }
      })
    }
  }),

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
    const syncedGroup = {
      ...existing,
      ...backendGroup,
      id: serverId,
      localId,
      status: 'synced',
      localOnly: false
    }
    return {
      groups: uniqueGroups([syncedGroup, ...state.groups.filter((group) => group !== existing)])
    }
  }),

  setGroupSyncStatus: (localId, status) => set((state) => ({
    groups: state.groups.map((group) => String(group.id) === String(localId) ? { ...group, status } : group)
  })),
}))

export default useGroupStore