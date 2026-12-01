const { createHash } = require('node:crypto')
const HEAD = 'chat/session/'
const CONTENT = 'chat/content/'
const DELETED = 'chat/deleted/'
const CHUNK_SIZE = 100_000
const failure = (name, message) => Object.assign(new Error(message), { name })

module.exports.createStorage = (utools) => {
  const revisions = new Map()
  const put = (doc) => {
    const result = utools.db.put(doc)
    if (!result.ok) throw failure('StorageError', result.message || 'Database write failed')
    return result.rev
  }
  const isDeleted = (id) => Boolean(utools.db.get(DELETED + id))
  const list = () => utools.db.allDocs(HEAD).filter((doc) => !isDeleted(doc.id))
  // 不可变内容块先写入，最后发布清单。同步不完整时不展示残缺消息。
  const load = (id) => {
    const head = utools.db.get(HEAD + id)
    if (!head || isDeleted(id)) return undefined
    const messages = head.messages.map((ref) => {
      let json = ''
      for (let index = 0; index < ref.parts; index++) {
        const chunk = utools.db.get(`${CONTENT}${id}/${ref.hash}/${index}`)
        if (!chunk) throw failure('SyncPendingError', 'Message content is still syncing')
        json += chunk.text
      }
      if (createHash('sha256').update(json).digest('hex') !== ref.hash)
        throw failure('SyncPendingError', 'Message content is incomplete')
      return JSON.parse(json)
    })
    revisions.set(id, head._rev)
    return {
      id,
      title: head.title,
      createdAt: head.createdAt,
      updatedAt: head.updatedAt,
      rootMessageId: head.rootMessageId,
      messages,
    }
  }
  const save = (session) => {
    if (isDeleted(session.id))
      throw failure('SessionDeletedError', 'Session was deleted on another device')
    const key = HEAD + session.id
    const current = utools.db.get(key)
    if (current && revisions.get(session.id) !== current._rev)
      throw failure('SessionConflictError', 'Session was changed on another device')
    const messages = session.messages.map((message) => {
      const json = JSON.stringify(message)
      const hash = createHash('sha256').update(json).digest('hex')
      const parts = Math.ceil(json.length / CHUNK_SIZE)
      for (let index = 0; index < parts; index++) {
        const _id = `${CONTENT}${session.id}/${hash}/${index}`
        if (!utools.db.get(_id))
          put({ _id, text: json.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE) })
      }
      return { hash, parts }
    })
    const head = {
      _id: key,
      ...(current ? { _rev: current._rev } : {}),
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      rootMessageId: session.rootMessageId,
      messages,
      fileIds: [
        ...new Set(
          session.messages.flatMap((m) => (m.role === 'user' ? m.files.map((f) => f.id) : []))
        ),
      ],
    }
    if (Buffer.byteLength(JSON.stringify(head)) > 900_000)
      throw new Error('Session has too many messages')
    revisions.set(session.id, put(head))
  }
  const remove = (id) => {
    if (!isDeleted(id)) put({ _id: DELETED + id, deletedAt: Date.now() })
    // 删除标记阻止旧设备复活会话；内容回收失败不撤销已完成的删除。
    for (const doc of [...utools.db.allDocs(`${CONTENT}${id}/`), utools.db.get(HEAD + id)].filter(
      Boolean
    )) {
      const result = utools.db.remove(doc)
      if (!result.ok) console.error('[storage] cleanup failed', result.message)
    }
    revisions.delete(id)
  }
  return {
    list: () =>
      list().map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt })),
    load,
    save,
    remove,
    isDeleted,
    rename: (id, title) => {
      const session = load(id)
      if (session) save({ ...session, title })
    },
    clear: () => {
      for (const head of list()) remove(head.id)
    },
    referencedFiles: () => new Set(list().flatMap((head) => head.fileIds)),
  }
}
