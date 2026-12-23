# Design reviewer policy

Start from [product design](product-design.md), [learned rules](design-memory/learned.md), and decisions in [Part 4](product-design-gaps.md#part-4-components). The guidance here says how to apply those rules to a code change. The component catalog, source, and token definitions establish what exists in the reviewed revision. A proposal for a component does not make it available or required.

- Report a rule violation only when this change introduces it. Re-indentation, moves, and edits that leave the existing off-system behavior as it was do not warrant a finding. Skip approved uses and active exceptions. Apply this scope even if another design document asks for a list of inherited issues. Every finding requires a fix in this change.
- Apply the [same-job copy rule in §7](product-design.md#7-reuse-never-invent) before treating a new restyle as a violation. Verify the named reference, or identify the existing screen and file in the base source if the reference is outside the scoped diff. Allow an exact copy of the visual treatment for the same job without a finding. Another applicable rule still takes precedence: do not allow a copied behavior that breaks §§1–6 or a copy for a different job just because it has a reference.
- Flag freshly hand-built UI when the styleguide has a component that does the same job. Examples include raw text links, file inputs, labels, and hand-drawn failure messages. Field validation stays next to the field. A styleguide toast used as shipped is fine where the product rules allow a toast.
- Review the product editor, including its on-screen media caps and its controls. The sent email's own dimensions and colors are outside that boundary.
- Flag raw visual values where an existing token or scale step applies, and hand-written or CSS breakpoints that conflict with the rulebook. A grid's fraction ratio on its own is fine.

When changing these decisions, see [the policy replay](design-review.md#change-the-design-policy). Keep the rationale in this document or the cited rulebook and the expected behavior in the case list.
