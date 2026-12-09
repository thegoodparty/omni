import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { isChunkLoadError } from '@shared/observability/isChunkLoadError'
import { reportChunkLoadFailure } from '@shared/observability/reportChunkLoadFailure'
import { reportClientError } from '@shared/observability/reportClientError'
import { createConfetti, type Confetti } from './confetti'
import { prefersReducedMotion } from './Reveal'

type ConfettiControls = Pick<
  Confetti,
  'pour' | 'burst' | 'addSurface' | 'makeRoom' | 'clear'
>

const ConfettiContext = createContext<ConfettiControls>({
  pour: () => undefined,
  burst: () => undefined,
  addSurface: () => undefined,
  makeRoom: () => undefined,
  clear: () => undefined,
})

export const useConfetti = (): ConfettiControls => useContext(ConfettiContext)

// One canvas over the whole frame. The physics library loads the first time
// a step asks for confetti, and never under reduced motion, where the
// celebration is left out and everything it surrounds stays.
export const ConfettiLayer = ({
  floorRef,
  leaving = false,
  children,
}: {
  // Pieces land on this element's top edge.
  floorRef: RefObject<HTMLElement | null>
  // The flow is closing: the canvas fades out with the stage under it.
  leaving?: boolean
  children: ReactNode
}): React.JSX.Element => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const confettiRef = useRef<Confetti | null>(null)
  const loadingRef = useRef<Promise<Confetti | null> | null>(null)
  // Bumped by clear, so a pour or pop asked for before the library arrived
  // does not start after the step that asked has gone.
  const epochRef = useRef(0)

  const controls = useMemo((): ConfettiControls => {
    const load = (): Promise<Confetti | null> => {
      if (prefersReducedMotion()) return Promise.resolve(null)
      loadingRef.current ??= import('matter-js')
        .then((matter) => {
          const canvas = canvasRef.current
          if (!canvas) return null
          confettiRef.current = createConfetti(
            matter.default,
            canvas,
            () => floorRef.current,
          )
          return confettiRef.current
        })
        .catch((err: Error) => {
          const context = { context: 'serveWarmWelcome.confetti' }
          if (isChunkLoadError(err)) reportChunkLoadFailure(err, context)
          else reportClientError(err, context)
          return null
        })
      return loadingRef.current
    }
    const run = (action: (confetti: Confetti) => void): void => {
      const epoch = epochRef.current
      void load().then((confetti) => {
        if (confetti && epoch === epochRef.current) action(confetti)
      })
    }
    return {
      pour: () => run((confetti) => confetti.pour()),
      burst: (from, count, above) =>
        run((confetti) => confetti.burst(from, count, above)),
      addSurface: (surface) => run((confetti) => confetti.addSurface(surface)),
      makeRoom: (above) => confettiRef.current?.makeRoom(above),
      clear: () => {
        epochRef.current += 1
        confettiRef.current?.clear()
      },
    }
  }, [floorRef])

  useEffect(() => () => confettiRef.current?.destroy(), [])

  // The confetti script adds and removes its own class on the canvas, so
  // this one is set beside it and not through className.
  useEffect(() => {
    canvasRef.current?.classList.toggle('leave', leaving)
  }, [leaving])

  return (
    <ConfettiContext.Provider value={controls}>
      {children}
      <canvas ref={canvasRef} aria-hidden className="confetti" />
    </ConfettiContext.Provider>
  )
}
