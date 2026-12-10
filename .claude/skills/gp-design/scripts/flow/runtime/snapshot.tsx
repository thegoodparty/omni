// Build-time snapshot of every screen and state as static HTML, at phone width and
// again at 1280 between <!--gp-1280--> comments, for check.py's copy and markup scans:
// chrome that only a desktop rail shows (an organization picker, a banner) counts
// as drawn. Overlays render in place (portal.tsx). With both
// products, the Win copy renders inside data-product="win" so the Serve vocabulary
// check skips it.
import { renderToStaticMarkup } from 'react-dom/server'
import type { ComponentType } from 'react'
import { StaticFrame } from './frame'
import {
  GoContext,
  ProductContext,
  StoreContext,
  makeStore,
  stepOrder,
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
      const html = `${render(Screen, p, values, 375)}<!--gp-1280-->${render(Screen, p, values, 1280)}<!--/gp-1280-->`
      return p === 'win' && products.length > 1
        ? `<div data-product="win">${html}</div>`
        : html
    })
    .join('')

export const snapshot = (
  flows: Record<string, FlowModule>,
  pageProduct: Product,
) => {
  const out: Record<
    string,
    {
      screens: Record<string, string>
      states: Record<string, { label: string; html: string }>
      affected: Record<string, { label: string; html: string }>
      steps: string[]
    }
  > = {}
  for (const [oid, flow] of Object.entries(flows)) {
    const products = flow.products?.length ? flow.products : [pageProduct]
    out[oid] = { screens: {}, states: {}, affected: {}, steps: stepOrder(flow) }
    for (const [step, screen] of Object.entries(flow.screens)) {
      out[oid].screens[step] = both(screen as ComponentType, products)
    }
    for (const [id, s] of Object.entries(flow.states ?? {})) {
      out[oid].states[id] = {
        label: s.label,
        html: both(s.screen as ComponentType, products, s.values),
      }
    }
    for (const [id, s] of Object.entries(flow.affected ?? {})) {
      out[oid].affected[id] = {
        label: `${s.label} (${s.where})`,
        html: both(s.screen as ComponentType, products),
      }
    }
  }
  return out
}
