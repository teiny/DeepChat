const fs = require('node:fs')
const path = require('node:path')

module.exports.createFileStore = ({ root, deviceId, deviceName, getPathForFile }) => {
  const directory = path.join(root, 'attachments')
  const registryPath = path.join(root, 'attachments.json')
  fs.mkdirSync(directory, { recursive: true })
  const entries = fs.existsSync(registryPath)
    ? JSON.parse(fs.readFileSync(registryPath, 'utf8'))
    : {}
  // 上次进程结束后仍未交给会话的草稿副本，在同步就绪后回收。
  for (const entry of Object.values(entries)) {
    if (!entry.owners.length) entry.released = true
  }
  const pending = new Map()
  const write = () => {
    fs.writeFileSync(registryPath + '.tmp', JSON.stringify(entries), { mode: 0o600 })
    fs.renameSync(registryPath + '.tmp', registryPath)
  }
  const removeManaged = (id) => {
    const entry = entries[id]
    if (!entry) return
    if (entry.managed) {
      // 只删除本机登记的专属目录直属文件，不信任同步数据中的路径。
      if (path.dirname(path.resolve(entry.originalPath)) !== path.resolve(directory))
        throw new Error('Invalid managed attachment path')
      if (fs.existsSync(entry.originalPath)) {
        if (fs.lstatSync(entry.originalPath).isSymbolicLink())
          throw new Error('Refusing attachment symlink')
        fs.unlinkSync(entry.originalPath)
      }
    }
    delete entries[id]
    write()
  }
  const release = (id) => {
    if (entries[id] && !entries[id].owners.length) {
      entries[id].released = true
      write()
      try {
        removeManaged(id)
      } catch (error) {
        console.error('[attachments] cleanup deferred', error.message)
      }
    }
  }
  const prepare = (id, file) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return Promise.reject(new Error('Invalid attachment ID'))
    if (entries[id]) return Promise.resolve(entries[id].reference)
    if (pending.has(id)) return pending.get(id)
    const task = (async () => {
      let originalPath = getPathForFile(file)
      const managed = !originalPath
      if (managed) {
        const bytes = Buffer.from(await file.arrayBuffer())
        const extension = path.extname(file.name).toLowerCase()
        originalPath = path.join(
          directory,
          id + (/^\.[a-z0-9]{1,12}$/.test(extension) ? extension : '')
        )
        fs.writeFileSync(originalPath, bytes, { flag: 'wx', mode: 0o600 })
      }
      const reference = {
        sourceDeviceId: deviceId,
        sourceDeviceName: deviceName,
        originalPath,
        managed,
      }
      entries[id] = { originalPath, managed, owners: [], reference }
      write()
      return reference
    })().finally(() => pending.delete(id))
    pending.set(id, task)
    return task
  }
  return {
    prepare,
    release,
    // 只读取本机注册的附件，其他设备的相同路径不能冒充本机原件。
    read: (id) => {
      const entry = entries[id]
      if (!entry || !fs.existsSync(entry.originalPath)) return undefined
      return fs.readFileSync(entry.originalPath)
    },
    path: (id) => entries[id]?.originalPath,
    own: (session) => {
      let changed = false
      for (const message of session.messages) {
        for (const file of message.role === 'user' ? message.files : []) {
          const entry = entries[file.id]
          if (entry && !entry.owners.includes(session.id)) {
            entry.owners.push(session.id)
            changed = true
          }
        }
      }
      if (changed) write()
    },
    cleanup: (isDeleted, includeDrafts = false, referencedFiles = new Set()) => {
      const failed = []
      for (const [id, entry] of Object.entries(entries)) {
        if (
          !referencedFiles.has(id) &&
          (entry.released ||
            (entry.owners.length && entry.owners.every(isDeleted)) ||
            (includeDrafts && !entry.owners.length))
        ) {
          try {
            removeManaged(id)
          } catch (error) {
            failed.push(id)
            console.error('[attachments] cleanup deferred', error.message)
          }
        }
      }
      return failed
    },
  }
}
