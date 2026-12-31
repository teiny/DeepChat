if (window.isSecureContext && 'serviceWorker' in navigator) {
  const worker = new URL('./service-worker.js', import.meta.url)
  navigator.serviceWorker.register(worker, { updateViaCache: 'none' }).catch(error => {
    console.warn('DeepChat could not enable offline access:', error)
  })
}
