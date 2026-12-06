// Mounts the flow on the prototype page, or one frame alone in ?view= mode.
// Page: [data-gp-head] gets Restart, Desktop preview, Canvas (when <main data-canvas>
// holds its link), Show how it's built and, with both products, the Serve / Win switch;
// [data-gp-flow] gets the 375 x 812 phone frame.
// ?view=phone|desktop[&step=<key>|&state=<key>|&affected=<key>][&product=win] shows one
// frame alone at the window's size: the Desktop preview tab, and shoot.mjs's screenshots.
// ?view=build shows the #build section alone: the Show how it's built tab.
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Button } from '@styleguide/components/ui/button'
import {
  ToggleGroup,
  ToggleGroupItem,
} from '@styleguide/components/ui/toggle-group'
import { Frame } from './frame'
import {
  GoContext,
  ProductContext,
  StoreContext,
  makeStore,
  type FlowModule,
  type FlowValues,
  type Product,
} from './index'

let restart: () => void = () => {}

const Missing = ({ what }: { what: string }) => (
  <p className="p-6 text-destructive">No screen "{what}" in this flow.</p>
)

const Navigator = ({
  flow,
  initial,
  values,
}: {
  flow: FlowModule
  initial: string
  values?: FlowValues
}) => {
  // visit changes on every go(), so going to the screen already showing starts it over.
  const [{ step, visit }, setNav] = useState({ step: initial, visit: 0 })
  const [store, setStore] = useState(() => makeStore(values))
  const ref = useRef<HTMLDivElement>(null)
  const go = (next: string) => {
    setNav((n) => ({ step: next, visit: n.visit + 1 }))
    ref.current?.closest('[data-gp-frame-scroll]')?.scrollTo(0, 0)
  }
  useEffect(() => {
    restart = () => {
      setStore(makeStore())
      go('entry')
    }
  })
  const Screen = flow.screens[step] as ComponentType | undefined
  return (
    <StoreContext.Provider value={store}>
      <GoContext.Provider value={go}>
        <div
          ref={ref}
          className="contents"
          data-gp-step={step}
          // Bubble, not capture: the element's own onClick (a useFlowState setter)
          // runs before the screen it sits on unmounts.
          onClick={(e) => {
            const target = (e.target as Element).closest('[data-go]')
            if (target) go(target.getAttribute('data-go') ?? 'entry')
          }}
          onKeyDown={(e) => {
            const target = (e.target as Element).closest(
              '[data-go][role="link"], [data-go][role="button"]',
            )
            if (!target || target !== e.target) return
            const role = target.getAttribute('role')
            if (e.key === 'Enter' || (e.key === ' ' && role === 'button')) {
              e.preventDefault()
              ;(target as HTMLElement).click()
            }
          }}
        >
          {Screen ? <Screen key={visit} /> : <Missing what={step} />}
        </div>
      </GoContext.Provider>
    </StoreContext.Provider>
  )
}

const Still = ({
  screen,
  values,
  what,
}: {
  screen?: ComponentType
  values?: FlowValues
  what: string
}) => {
  const store = useMemo(() => makeStore(values), [values])
  const Screen = screen
  return (
    <StoreContext.Provider value={store}>
      {Screen ? <Screen /> : <Missing what={what} />}
    </StoreContext.Provider>
  )
}

const productsOf = (flow: FlowModule): Product[] =>
  flow.products?.length ? flow.products : [flow.product ?? 'serve']

const Page = ({
  flow,
  head,
  mount,
}: {
  flow: FlowModule
  head: Element | null
  mount: Element | null
}) => {
  const products = productsOf(flow)
  const [product, setProduct] = useState<Product>(products[0])
  const canvas =
    document.querySelector<HTMLElement>('main[data-canvas]')?.dataset.canvas ??
    null
  const preview = `?view=desktop${products.length > 1 ? `&product=${product}` : ''}`
  const link = (id: string, href: string, label: string) => (
    <Button id={id} variant="outline" size="small" asChild>
      <a href={href} target="_blank" rel="noopener">
        {label}
      </a>
    </Button>
  )
  return (
    <ProductContext.Provider value={product}>
      {head
        ? createPortal(
            <>
              <Button
                id="restart"
                variant="outline"
                size="small"
                onClick={() => restart()}
              >
                Restart
              </Button>
              {link('desktop-preview', preview, 'Desktop preview')}
              {canvas ? link('canvas', canvas, 'Canvas') : null}
              {link('build-view', '?view=build', 'Show how it’s built')}
              {products.length > 1 ? (
                <ToggleGroup
                  id="product"
                  type="single"
                  variant="outline"
                  value={product}
                  onValueChange={(v) => v && setProduct(v as Product)}
                  aria-label="Product"
                >
                  {products.map((p) => (
                    <ToggleGroupItem key={p} value={p}>
                      {p === 'win' ? 'Win' : 'Serve'}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              ) : null}
            </>,
            head,
          )
        : null}
      {mount
        ? createPortal(
            <Frame className="gp-frame gp-frame--phone" id="frame">
              <Navigator flow={flow} initial="entry" />
            </Frame>,
            mount,
          )
        : null}
    </ProductContext.Provider>
  )
}

const View = ({
  flow,
  view,
  params,
}: {
  flow: FlowModule
  view: string
  params: URLSearchParams
}) => {
  const product =
    (params.get('product') as Product | null) ?? productsOf(flow)[0]
  const state = params.get('state')
  const affected = params.get('affected')
  const still = state
    ? { key: state, s: flow.states?.[state] }
    : affected
      ? { key: affected, s: flow.affected?.[affected] }
      : null
  return (
    <ProductContext.Provider value={product}>
      <Frame className={`gp-frame gp-frame--view-${view}`}>
        {still ? (
          <Still
            screen={still.s?.screen as ComponentType | undefined}
            values={still.s?.values}
            what={still.key}
          />
        ) : (
          <Navigator
            flow={flow}
            initial={params.get('step') ?? 'entry'}
            values={
              flow.steps.find((s) => s.key === params.get('step'))?.values
            }
          />
        )}
      </Frame>
    </ProductContext.Provider>
  )
}

export const mount = (flow: FlowModule) => {
  ;(window as unknown as { gpFlow: unknown }).gpFlow = {
    steps: flow.steps,
    paths: flow.paths ?? {},
    screens: Object.keys(flow.screens),
    states: Object.keys(flow.states ?? {}),
    affected: Object.keys(flow.affected ?? {}),
    products: productsOf(flow),
  }
  const params = new URLSearchParams(location.search)
  const view = params.get('view')
  if (view === 'build') {
    document.body.dataset.view = view
    const host = document.createElement('div')
    host.id = 'gp-view'
    document.body.append(host)
    const build = document.getElementById('build')
    if (build) {
      build.hidden = false
      host.append(build)
    }
    return
  }
  if (view === 'phone' || view === 'desktop') {
    document.body.dataset.view = view
    const host = document.createElement('div')
    host.id = 'gp-view'
    document.body.append(host)
    createRoot(host).render(<View flow={flow} view={view} params={params} />)
    return
  }
  const host = document.createElement('div')
  host.hidden = true
  document.body.append(host)
  createRoot(host).render(
    <Page
      flow={flow}
      head={document.querySelector('[data-gp-head]')}
      mount={document.querySelector('[data-gp-flow]')}
    />,
  )
}
