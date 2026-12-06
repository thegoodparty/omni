// Build-time snapshot of every screen, state and affected place as static HTML,
// at 375 and 1280, for lint.mjs's copy scans. Overlays render in place
// (portal.tsx). With both products, Win copy sits between <!--gp-win--> comments
// so the Serve vocabulary scan skips it.
import { renderToStaticMarkup } from 'react-dom/server'
import type { ComponentType } from 'react'
import { StaticFrame } from './frame'
import {
  GoContext,
  ProductContext,
  StoreContext,
  makeStore,
  type FlowModule,
  type FlowValues,
  type Product,
} from './index'

const render = (
  Screen: ComponentType,
  product: Product,
  values: FlowValues | undefined,
  width: number,
) =>
  renderToStaticMarkup(
    <ProductContext.Provider value={product}>
      <StoreContext.Provider value={makeStore(values)}>
        <GoContext.Provider value={() => {}}>
          <StaticFrame width={width}>
            <Screen />
          </StaticFrame>
        </GoContext.Provider>
      </StoreContext.Provider>
    </ProductContext.Provider>,
  )

const both = (
  Screen: ComponentType,
  products: Product[],
  values?: FlowValues,
) =>
  products
    .map((p) => {
      const html = `${render(Screen, p, values, 375)}${render(Screen, p, values, 1280)}`
      return p === 'win' && products.length > 1
        ? `<!--gp-win-->${html}<!--/gp-win-->`
        : html
    })
    .join('')

export const snapshot = (flow: FlowModule) => {
  const products = flow.products?.length
    ? flow.products
    : [flow.product ?? 'serve']
  const out: Record<string, Record<string, string>> = {
    screens: {},
    states: {},
    affected: {},
  }
  for (const [key, screen] of Object.entries(flow.screens))
    out.screens[key] = both(
      screen as ComponentType,
      products,
      flow.steps.find((s) => s.key === key)?.values,
    )
  for (const [key, s] of Object.entries(flow.states ?? {}))
    out.states[key] = both(s.screen as ComponentType, products, s.values)
  for (const [key, s] of Object.entries(flow.affected ?? {}))
    out.affected[key] = both(s.screen as ComponentType, products, s.values)
  return {
    products,
    steps: flow.steps.map(({ key, label }) => ({ key, label })),
    states: Object.fromEntries(
      Object.entries(flow.states ?? {}).map(([k, s]) => [
        k,
        { label: s.label, of: s.of },
      ]),
    ),
    affected: Object.fromEntries(
      Object.entries(flow.affected ?? {}).map(([k, s]) => [
        k,
        { label: s.label },
      ]),
    ),
    screenKeys: Object.keys(flow.screens),
    paths: flow.paths ?? {},
    html: out,
  }
}
