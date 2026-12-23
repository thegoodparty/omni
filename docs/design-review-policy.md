# Design reviewer policy

Start from [product design](product-design.md), [learned rules](design-memory/learned.md), and decisions in [Part 4](product-design-gaps.md#part-4-components). The guidance here says how to apply those rules to a code change. The component catalog, source, and token definitions establish what exists in the reviewed revision. A proposal for a component does not make it available or required.

- Report newly introduced off-system UI. Re-indentation and code moved from elsewhere in the change are existing behavior. If new UI copies off-system styling from a sibling screen, report the new use and say whether fixing it would make the screens differ. Skip approved uses and active exceptions.
- Flag freshly hand-built UI when the styleguide has a component that does the same job. Examples include raw text links, file inputs, labels, and hand-drawn failure messages. Field validation stays next to the field. A styleguide toast used as shipped is fine where the product rules allow a toast.
- Review the product editor, including its on-screen media caps and its controls. The sent email's own dimensions and colors are outside that boundary.
- Flag raw visual values where an existing token or scale step applies, and hand-written or CSS breakpoints that conflict with the rulebook. A grid's fraction ratio on its own is fine.

When changing these decisions, see [the policy replay](design-review.md#change-the-design-policy). Keep the rationale in this document or the cited rulebook and the expected behavior in the case list.
