export const reportError = (action: string) => (error: unknown) => {
  // oxlint-disable-next-line no-console
  console.error(`[${action}]`, error)
}
