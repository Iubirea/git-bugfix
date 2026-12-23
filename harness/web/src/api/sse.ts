import type { HarnessSseEvent } from './types'

export function subscribeHarnessEvents(
  projectId: string | null,
  onEvent: (event: HarnessSseEvent) => void,
): () => void {
  const params = new URLSearchParams()
  if (projectId) params.set('projectId', projectId)
  const token = new URLSearchParams(window.location.search).get('token')
  if (token) params.set('token', token)

  const url = `/api/v1/events${params.toString() ? `?${params.toString()}` : ''}`
  const source = new EventSource(url)

  const handle = (raw: MessageEvent<string>): void => {
    try {
      const parsed = JSON.parse(raw.data) as HarnessSseEvent
      onEvent(parsed)
    } catch {
      // ignore malformed event payload
    }
  }

  const eventTypes = [
    'models.catalog.updated',
    'task.context.updated',
    'task.node.started',
    'task.node.finished',
    'task.question',
    'task.done',
    'task.failed',
    'task.stopped',
  ]
  for (const evType of eventTypes) {
    source.addEventListener(evType, handle as EventListener)
  }
  source.onmessage = handle

  return () => {
    source.close()
  }
}
