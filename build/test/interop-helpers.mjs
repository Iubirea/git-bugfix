import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

export async function until(fn) {
  for (let i = 0; i < 100; i++) {
    const result = await fn()
    if (result) return result
    await delay(100)
  }
  assert.fail('等待线程超时')
}

export function replyItem(res, item) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of [
    { type: 'response.created', response: { id: 'res' } },
    { type: 'response.output_item.done', item },
    { type: 'response.completed', response: { id: 'res', usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } },
  ]) res.write('data: ' + JSON.stringify(event) + '\n\n')
  res.end()
}
