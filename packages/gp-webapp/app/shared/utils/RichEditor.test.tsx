import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import RichEditor from './RichEditor'

const getField = () => screen.findByRole('textbox')

const selectText = (field: HTMLElement, from: number, to: number) => {
  const { editor } = field as HTMLElement & { editor: Editor }
  vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
    left: 0,
    right: 50,
    top: 0,
    bottom: 20,
  })
  act(() => {
    field.focus()
    editor.commands.setTextSelection({ from, to })
  })
}

it('exposes the visible field label and validation state to assistive technology', async () => {
  const { rerender } = render(
    <>
      <span id="bio-label">Your bio</span>
      <RichEditor ariaLabelledBy="bio-label" />
    </>,
  )
  const field = await screen.findByRole('textbox', { name: 'Your bio' })
  expect(field).toHaveAttribute('aria-invalid', 'false')
  rerender(
    <>
      <span id="bio-label">Your bio</span>
      <RichEditor ariaLabelledBy="bio-label" error />
    </>,
  )
  expect(field).toHaveAttribute('aria-invalid', 'true')
})

it('loads saved formatting and counts text across paragraphs', async () => {
  const onTextLengthChange = vi.fn()
  render(
    <RichEditor
      initialText="<h2>About me</h2><p><strong>Local</strong> work</p>"
      onTextLengthChange={onTextLengthChange}
    />,
  )

  const field = await getField()
  expect(field.querySelector('h2')).toHaveTextContent('About me')
  expect(field.querySelector('strong')).toHaveTextContent('Local')
  expect(onTextLengthChange).toHaveBeenLastCalledWith(19)
})

it('loads replacement HTML without reporting it as a user edit', async () => {
  const onChangeCallback = vi.fn()
  const { rerender } = render(
    <RichEditor
      initialText="<p>First</p>"
      onChangeCallback={onChangeCallback}
    />,
  )
  const field = await getField()
  rerender(
    <RichEditor
      initialText="<p>Second</p>"
      onChangeCallback={onChangeCallback}
    />,
  )
  expect(field).toHaveTextContent('Second')
  expect(onChangeCallback).not.toHaveBeenCalled()
})

it('emits edited HTML, then emits it with the blur flag', async () => {
  const onChangeCallback = vi.fn()
  render(
    <RichEditor
      initialText="<p><em>Original</em></p>"
      onChangeCallback={onChangeCallback}
      hideToolbar
    />,
  )
  const field = await getField()
  const emphasized = screen.getByText('Original')
  act(() => {
    emphasized.textContent = 'Edited'
  })
  await waitFor(() =>
    expect(onChangeCallback).toHaveBeenLastCalledWith('<p><em>Edited</em></p>'),
  )

  fireEvent.blur(field)
  expect(onChangeCallback).toHaveBeenLastCalledWith('<p><em>Edited</em></p>', 1)
})

it('reports user edits to the latest callbacks', async () => {
  const originalChange = vi.fn()
  const originalLength = vi.fn()
  const onChangeCallback = vi.fn()
  const onTextLengthChange = vi.fn()
  const { rerender } = render(
    <RichEditor
      initialText="<p>Original</p>"
      onChangeCallback={originalChange}
      onTextLengthChange={originalLength}
    />,
  )
  const field = await getField()
  originalLength.mockClear()
  rerender(
    <RichEditor
      initialText="<p>Original</p>"
      onChangeCallback={onChangeCallback}
      onTextLengthChange={onTextLengthChange}
    />,
  )
  const { editor } = field as HTMLElement & { editor: Editor }
  act(() => {
    editor.commands.setContent('<p>Edited</p>')
  })
  expect(onChangeCallback).toHaveBeenLastCalledWith('<p>Edited</p>')
  expect(onTextLengthChange).toHaveBeenLastCalledWith(6)
  expect(originalChange).not.toHaveBeenCalled()
  expect(originalLength).not.toHaveBeenCalled()
})

it('formats selected text using the floating toolbar', async () => {
  const onChangeCallback = vi.fn()
  render(
    <RichEditor
      initialText="<p>Selected</p>"
      onChangeCallback={onChangeCallback}
    />,
  )
  selectText(await getField(), 1, 9)

  fireEvent.click(await screen.findByRole('button', { name: 'Bold' }))
  expect(onChangeCallback).toHaveBeenLastCalledWith(
    '<p><strong>Selected</strong></p>',
  )
})

it.each([
  ['example.org', 'https://example.org'],
  ['example.org:8443/events', 'https://example.org:8443/events'],
  ['/events', '/events'],
  ['../events', '../events'],
  ['#events', '#events'],
  ['//example.org/events', '//example.org/events'],
  ['mailto:hello@example.org', 'mailto:hello@example.org'],
])(
  'sets the link URL %s to %s without changing the selected text',
  async (url, href) => {
    render(<RichEditor initialText="<p>Selected</p>" />)
    const field = await getField()
    selectText(field, 1, 9)
    fireEvent.click(await screen.findByRole('button', { name: 'Link' }))
    const input = screen.getByRole('textbox', { name: 'Link URL' })
    fireEvent.change(input, { target: { value: url } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(field.querySelector('a')).toHaveAttribute('href', href)
    expect(field.querySelector('a')).toHaveTextContent('Selected')
  },
)

it('keeps legacy bullet and numbered lists distinct', async () => {
  render(
    <RichEditor
      initialText={
        '<ol><li data-list="bullet">Bullet</li><li data-list="ordered">Numbered</li></ol>'
      }
    />,
  )
  const field = await getField()
  expect(field.querySelector('ul')).toHaveTextContent('Bullet')
  expect(field.querySelector('ol')).toHaveTextContent('Numbered')
})

it('accepts edits that shorten pre-existing text above the cap', async () => {
  const onChangeCallback = vi.fn()
  render(
    <RichEditor
      initialText="<p>Existing</p>"
      maxLength={4}
      onChangeCallback={onChangeCallback}
    />,
  )
  const field = await getField()
  const { editor } = field as HTMLElement & { editor: Editor }
  act(() => {
    editor.commands.deleteRange({ from: 8, to: 9 })
  })
  expect(onChangeCallback).toHaveBeenLastCalledWith('<p>Existin</p>')
})

it('keeps existing text over the cap but does not let it grow', async () => {
  const onChangeCallback = vi.fn()
  render(
    <RichEditor
      initialText="<p>Existing</p>"
      maxLength={4}
      onChangeCallback={onChangeCallback}
    />,
  )
  const field = await getField()
  const paragraph = screen.getByText('Existing')
  act(() => {
    paragraph.textContent = 'Existing!'
  })
  await waitFor(() => expect(field).toHaveTextContent(/^Existing$/))
  expect(onChangeCallback).not.toHaveBeenCalled()
})
