import { describe, expect, it } from 'vitest'
import { Turns } from './turns'

const never = new AbortController().signal

describe('taking turns', () => {
  it('first come, first served, one at a time for each key', async () => {
    const t = new Turns()
    const order: string[] = []
    const a = (await t.take('repo', never))!
    const b = t.take('repo', never).then((end) => (order.push('b'), end!))
    const c = t.take('repo', never).then((end) => (order.push('c'), end!))
    const other = await t.take('elsewhere', never)
    expect(other).toBeTruthy()
    expect(order).toEqual([])
    a()
    a() // ending twice gives no second turn away
    ;(await b)()
    ;(await c)()
    expect(order).toEqual(['b', 'c'])
    expect(await t.take('repo', never)).toBeTruthy()
  })

  it('one stopped while it waits leaves the line, and the next still gets its turn', async () => {
    const t = new Turns()
    const a = (await t.take('repo', never))!
    const stop = new AbortController()
    const b = t.take('repo', stop.signal)
    const c = t.take('repo', never)
    stop.abort()
    expect(await b).toBeNull()
    a()
    expect(await c).toBeTruthy()
    expect(await t.take('repo', stop.signal)).toBeNull()
  })

  it('lets a few at once when it may', async () => {
    const t = new Turns(2)
    const a = await t.take('here', never)
    await t.take('here', never)
    let third = false
    const c = t.take('here', never).then(() => (third = true))
    await Promise.resolve()
    expect(third).toBe(false)
    a!()
    await c
    expect(third).toBe(true)
  })
})
