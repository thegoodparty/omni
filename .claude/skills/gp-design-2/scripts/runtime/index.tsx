// gp-flow: what a flow file imports besides react and the styleguide.
// A flow file (assets/flow-template.tsx) exports:
//   steps:    [{ key: 'entry', label: 'Outreach page' }, ...]  the flow in order, entry first, exit last;
//             the canvas lays its rows out in this order; values (optional) starts that step's
//             useFlowState when it is shot alone, as the happy path leaves it
//   screens:  { entry: () => <...>, review: () => <...> }  one per step key, plus any screen a path reaches
//   states:   { 'send-failed': { label: 'Send fails', of: 'review', screen: () => <...>, values } }
//             what clicking can't reach; of names the step it belongs to
//   affected: { home: { label: 'Home: the new task card', screen: () => <...> } }  other places whose look changes
//   product:  'win' | 'serve'; or products: ['serve', 'win'] when the task names both
//   paths:    { 'Send a test': ['editor', { click: 'Send a test' }, 'review'] }
//             a screen key clicks the data-go to it, { click } clicks a control by its text,
//             { wait } waits for a screen that opens by itself, { key } presses a key
// Any element with data-go="<screen key>" opens that screen when clicked.
// useFlowState(key, initial) keeps a choice across screens; Restart clears it.
import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  type ReactNode,
} from 'react'

export type Product = 'win' | 'serve'
export type Screen = () => ReactNode
export type Screens = { entry: Screen } & Record<string, Screen>
export type FlowValues = Record<string, unknown>
export type Steps = Array<{ key: string; label: string; values?: FlowValues }>
export type Paths = Record<
  string,
  Array<string | { click: string } | { wait: string } | { key: string }>
>
export type States = Record<
  string,
  { label: string; of: string; screen: Screen; values?: FlowValues }
>
export type Affected = Record<
  string,
  { label: string; screen: Screen; values?: FlowValues }
>
export type FlowModule = {
  steps: Steps
  screens: Screens
  states?: States
  affected?: Affected
  product?: Product
  products?: Product[]
  paths?: Paths
}

export const ProductContext = createContext<Product>('serve')
export const GoContext = createContext<(step: string) => void>(() => {})

export const useProduct = () => useContext(ProductContext)

export const useGo = () => useContext(GoContext)

type Store = { values: FlowValues; listeners: Set<() => void> }
export const makeStore = (values: FlowValues = {}): Store => ({
  values: { ...values },
  listeners: new Set(),
})
export const StoreContext = createContext<Store>(makeStore())

export const useFlowState = <T,>(key: string, initial: T) => {
  const store = useContext(StoreContext)
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    store.listeners.add(rerender)
    return () => {
      store.listeners.delete(rerender)
    }
  }, [store])
  const value = (key in store.values ? store.values[key] : initial) as T
  const set = (next: T) => {
    store.values[key] = next
    store.listeners.forEach((l) => l())
  }
  return [value, set] as const
}
