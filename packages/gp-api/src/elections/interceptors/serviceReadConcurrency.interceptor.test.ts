import { CallHandler, ExecutionContext, Logger } from '@nestjs/common'
import { Observable, lastValueFrom } from 'rxjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ElectionReadShedException,
  SERVICE_READ_MAX_IN_FLIGHT,
  SERVICE_READ_MAX_QUEUED,
  SERVICE_READ_MAX_WAIT_MS,
  SERVICE_READ_RETRY_AFTER_SECONDS,
  ServiceReadConcurrencyInterceptor,
} from './serviceReadConcurrency.interceptor'

const contextFor = (req: object) =>
  ({
    switchToHttp: () => ({ getRequest: () => req }),
  }) as unknown as ExecutionContext

const machine = { serviceReader: {} }

function deferredHandler() {
  let finish: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (finish = resolve))
  const started = vi.fn()
  const handler: CallHandler = {
    handle: () => {
      started()
      return new Observable<string>((sub) => {
        void gate.then(() => {
          sub.next('ok')
          sub.complete()
        })
      })
    },
  }
  return { handler, finish, started }
}

describe('ServiceReadConcurrencyInterceptor', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not gate human callers', async () => {
    const interceptor = new ServiceReadConcurrencyInterceptor()
    const { handler, finish, started } = deferredHandler()
    const runs = Array.from({ length: SERVICE_READ_MAX_IN_FLIGHT + 5 }, () =>
      lastValueFrom(interceptor.intercept(contextFor({}), handler)),
    )
    expect(started).toHaveBeenCalledTimes(SERVICE_READ_MAX_IN_FLIGHT + 5)
    finish()
    await Promise.all(runs)
  })

  it('holds machine reads over the cap until a slot frees', async () => {
    const interceptor = new ServiceReadConcurrencyInterceptor()
    const { handler, finish, started } = deferredHandler()
    const runs = Array.from({ length: SERVICE_READ_MAX_IN_FLIGHT + 5 }, () =>
      lastValueFrom(interceptor.intercept(contextFor(machine), handler)),
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toHaveBeenCalledTimes(SERVICE_READ_MAX_IN_FLIGHT)
    finish()
    await expect(Promise.all(runs)).resolves.toHaveLength(
      SERVICE_READ_MAX_IN_FLIGHT + 5,
    )
    expect(started).toHaveBeenCalledTimes(SERVICE_READ_MAX_IN_FLIGHT + 5)
  })

  it('refuses a machine read that waits past the short cap, carrying its retry hint', async () => {
    vi.useFakeTimers()
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined)
    const interceptor = new ServiceReadConcurrencyInterceptor()
    const { handler, finish } = deferredHandler()
    const held = Array.from({ length: SERVICE_READ_MAX_IN_FLIGHT }, () =>
      lastValueFrom(interceptor.intercept(contextFor(machine), handler)),
    )
    const waiting = lastValueFrom(
      interceptor.intercept(contextFor(machine), handler),
    )
    let state = 'pending'
    void waiting.then(
      () => {
        state = 'resolved'
      },
      () => {
        state = 'refused'
      },
    )
    const assertion = expect(waiting).rejects.toBeInstanceOf(
      ElectionReadShedException,
    )
    // Refused after the wait, not before it: a parked read still rides out the
    // handover when a heavy read frees its slot.
    await vi.advanceTimersByTimeAsync(SERVICE_READ_MAX_WAIT_MS - 1)
    expect(state).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(state).toBe('refused')
    const refused = (await waiting.catch((error: unknown) => error)) as
      | ElectionReadShedException
      | undefined
    // The hint travels on the exception, because a duplicate that joined this
    // read rethrows it and answers its own caller from it.
    expect(refused?.getStatus()).toBe(503)
    expect(refused?.message).toBe('Election data is busy')
    expect(refused?.retryAfterSeconds).toBe(SERVICE_READ_RETRY_AFTER_SECONDS)
    // This warning is the only line a refusal writes, so it is what a shed is
    // counted by after deploy: it has to carry the message and status the
    // incident is queried by, not only words invented here (ENG-11826).
    expect(warn.mock.calls.at(-1)?.[0]).toMatchObject({
      statusCode: 503,
      exception: { message: 'Election data is busy' },
      retryAfterSeconds: SERVICE_READ_RETRY_AFTER_SECONDS,
    })
    warn.mockRestore()
    finish()
    await Promise.all(held)
  })

  it('refuses at once once the waiting room is full, without taking a slot', async () => {
    vi.useFakeTimers()
    const interceptor = new ServiceReadConcurrencyInterceptor()
    const { handler, finish, started } = deferredHandler()
    const held = Array.from({ length: SERVICE_READ_MAX_IN_FLIGHT }, () =>
      lastValueFrom(interceptor.intercept(contextFor(machine), handler)),
    )
    const parked = Array.from({ length: SERVICE_READ_MAX_QUEUED }, () =>
      lastValueFrom(interceptor.intercept(contextFor(machine), handler)),
    )
    await expect(
      lastValueFrom(interceptor.intercept(contextFor(machine), handler)),
    ).rejects.toMatchObject({
      retryAfterSeconds: SERVICE_READ_RETRY_AFTER_SECONDS,
    })
    expect(started).toHaveBeenCalledTimes(SERVICE_READ_MAX_IN_FLIGHT)
    finish()
    await Promise.all([...held, ...parked])
    expect(started).toHaveBeenCalledTimes(
      SERVICE_READ_MAX_IN_FLIGHT + SERVICE_READ_MAX_QUEUED,
    )
  })

  it('shares one budget across interceptor instances', async () => {
    const { handler, finish, started } = deferredHandler()
    const held = Array.from({ length: SERVICE_READ_MAX_IN_FLIGHT }, () =>
      lastValueFrom(
        new ServiceReadConcurrencyInterceptor().intercept(
          contextFor(machine),
          handler,
        ),
      ),
    )
    const extra = lastValueFrom(
      new ServiceReadConcurrencyInterceptor().intercept(
        contextFor(machine),
        handler,
      ),
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toHaveBeenCalledTimes(SERVICE_READ_MAX_IN_FLIGHT)
    finish()
    await Promise.all([...held, extra])
    expect(started).toHaveBeenCalledTimes(SERVICE_READ_MAX_IN_FLIGHT + 1)
  })
})
