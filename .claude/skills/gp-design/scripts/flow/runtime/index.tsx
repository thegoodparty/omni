// gp-flow: what a flow file imports besides react and the styleguide.
// A flow file (assets/flow-template.tsx) exports:
//   screens: { entry: () => <...>, '1': () => <...> }  the clickable flow; entry is where the user starts
//   steps (optional): [{ key: 'entry', label: 'Outreach' }, { key: '1', label: 'Pick the office' }]
//            the happy path in order, entry first.
//            Without it the order is entry then the first path's screens, else the
//            screens' key order (stepOrder below)
//   states:  { 'upload-failed': { label: 'The file has no phone column', of: '1', screen: () => <...>, values: { color: 'blue' } } }
//            Other states; of (optional) is the screen key the state belongs to, values
//            (optional) seeds useFlowState for that state
//   affected (optional): { 'contacts-list': { label: 'Contacts list', where: 'Contacts > All', screen: () => <...> } }
//            screens elsewhere in the product the change touches; ?affected=<key> shows one,
//            and shoot.mjs screenshots each at 375 and 1280
//   products (optional): ['serve', 'win'] when the ticket names both; the page shows a Serve / Win switch
//   paths (optional): { 'Send with a photo': ['goal', { click: 'Add a photo' }, 'review'] }
//            each path from entry: a screen key clicks the data-go to it, { click } clicks
//            a control by its text and stays, { wait } waits for a screen that opens by
//            itself (a draft that finishes); shoot.mjs walks each at 375 and 1280
// Any element with data-go="<screen key>" opens that screen when clicked.
// useFlowState(key, initial) keeps a choice across screens (a picked color, a removed
// photo); Restart clears it, and each state starts from its own values.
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
export type Paths = Record<
  string,
  Array<string | { click: string } | { wait: string } | { key: string }>
>
export type Steps = { key: string; label: string }[]
export type States = Record<
  string,
  { label: string; screen: Screen; values?: FlowValues; of?: string }
>
// Screens off the happy path (a drawer, an edit opened from review): the label
// the canvas shows and of, the step they hang off.
export type Asides = Record<string, { label: string; of: string }>
export type Affected = Record<
  string,
  { label: string; where: string; screen: Screen; of?: string }
>
export type FlowModule = {
  screens: Screens
  steps?: Steps
  states?: States
  affected?: Affected
  asides?: Asides
  products?: Product[]
  paths?: Paths
}

// The happy path's screen keys in order, for a flow with or without steps.
export const stepOrder = (flow: FlowModule): string[] => {
  if (flow.steps?.length) return flow.steps.map((s) => s.key)
  const first = Object.values(flow.paths ?? {})[0]
  if (first) {
    const keys = first.flatMap((s) =>
      typeof s === 'string' ? [s] : 'wait' in s ? [s.wait] : [],
    )
    return [...new Set(['entry', ...keys])].filter((k) => k in flow.screens)
  }
  return Object.keys(flow.screens)
}

export const ProductContext = createContext<Product>('serve')
export const GoContext = createContext<(step: string) => void>(() => {})

// The product the page's switch shows. Keep one copy object per product, the way the product does.
export const useProduct = () => useContext(ProductContext)

// Open a screen from code, for a step that moves on by itself (an upload that finishes).
export const useGo = () => useContext(GoContext)

type Store = { values: FlowValues; listeners: Set<() => void> }
export const makeStore = (values: FlowValues = {}): Store => ({
  values: { ...values },
  listeners: new Set(),
})
export const StoreContext = createContext<Store>(makeStore())

// A value every screen of this flow shares, like useState across data-go steps.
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
