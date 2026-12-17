;(() => {
  let remaining = 30
  function send(err, fallback) {
    if (remaining-- <= 0) return
    const message = String(err?.message || fallback || '浏览器错误').slice(0, 512)
    const stack = String(err?.stack || new Error(message).stack).slice(0, 6000)
    fetch(new URL('client-error', location.href), {
      method: 'POST', redirect: 'error', keepalive: true,
      body: JSON.stringify({message, stack}),
    }).catch(() => {})
  }
  window.addEventListener('error', event => send(event.error, event.message))
  window.addEventListener('unhandledrejection', event => send(event.reason, String(event.reason)))
})()
