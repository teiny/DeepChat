import { createStore } from 'zustand/vanilla'

type DialogOptions = { title: string; content?: string; editable?: boolean; choices?: string[]; confirmText?: string; danger?: boolean }
type Dialog = DialogOptions & { finish: (value: string | null) => void }
export const useFeedback = createStore<{ dialog: Dialog | null; notice: string }>(() => ({ dialog: null, notice: '' }))
let noticeTimer: ReturnType<typeof setTimeout> | undefined

export function toast(message: string, duration = 1200) {
  clearTimeout(noticeTimer)
  useFeedback.setState({ notice: message })
  noticeTimer = setTimeout(() => { useFeedback.setState({ notice: '' }) }, duration)
}

function openDialog(options: DialogOptions): Promise<string | null> {
  useFeedback.getState().dialog?.finish(null)
  return new Promise(resolve => {
    useFeedback.setState({ dialog: { ...options, finish(value) { useFeedback.setState({ dialog: null }); resolve(value) } } })
  })
}

export const confirmAction = async (options: DialogOptions) => await openDialog(options) !== null
export const askText = (title: string, content: string) => openDialog({ title, content, editable: true })
export const chooseAction = async (choices: string[]) => {
  const result = await openDialog({ title: '会话操作', choices })
  return result === null ? null : Number(result)
}
export function clearFeedback() {
  clearTimeout(noticeTimer)
  useFeedback.setState({ notice: '' })
  useFeedback.getState().dialog?.finish(null)
}
