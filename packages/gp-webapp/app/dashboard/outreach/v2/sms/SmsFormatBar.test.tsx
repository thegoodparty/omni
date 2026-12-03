import { beforeAll, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { render } from 'helpers/test-utils/render'
import { SmsComposeStep } from './SmsComposeStep'
import {
  PLACE_CURSOR_ERROR,
  SELECT_WORDS_ERROR,
  STYLE_LOCKED_ERROR,
} from './SmsFormatBar'

// Styling and inserting scroll the message to the cursor, which jsdom cannot
// measure.
beforeAll(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [],
  })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(),
  })
})

const MESSAGE =
  'Hello {first_name}, the park opens Saturday. Reply STOP to opt out.'
const OPT_OUT_START = MESSAGE.indexOf('Reply')

const renderStep = async (formatting = true) => {
  const onMessageChange = vi.fn()
  const Step = () => {
    const [message, setMessage] = useState(MESSAGE)
    return (
      <SmsComposeStep
        isServe={false}
        tone="warm"
        onToneChange={vi.fn()}
        standardsFailures={[]}
        unfilledBrackets={[]}
        identificationExample="this is Jane, your Mayor."
        paidForByText={null}
        onAddRequiredBack={vi.fn()}
        message={message}
        onMessageChange={(next) => {
          onMessageChange(next)
          setMessage(next)
        }}
        mergeTagChannel="peerly"
        hasWrittenBody
        composedLength={message.length}
        aiAction="improve"
        onAiAction={vi.fn()}
        isDrafting={false}
        isDraftError={false}
        canUndo={false}
        onUndo={vi.fn()}
        imagePreviewUrl="blob:image"
        onImageChange={vi.fn()}
        imageError={null}
        onImageError={vi.fn()}
        continueAttempts={0}
        {...(formatting && {
          formatting: {
            lockedRanges: [{ start: OPT_OUT_START, end: MESSAGE.length }],
          },
        })}
      />
    )
  }
  render(<Step />)
  const box = await screen.findByRole('textbox', { name: 'Message body' })
  const editor = (box as HTMLElement & { editor: Editor }).editor
  return { editor, onMessageChange }
}

const select = (editor: Editor, needle: string) => {
  let from = -1
  editor.state.doc.descendants((node, pos) => {
    if (from !== -1 || !node.isText) return
    const index = node.text?.indexOf(needle) ?? -1
    if (index !== -1) from = pos + index
  })
  act(() => {
    editor.commands.setTextSelection({ from, to: from + needle.length })
  })
}

describe('SmsFormatBar', () => {
  it('is off unless the surface turns it on', async () => {
    await renderStep(false)
    expect(screen.queryByRole('button', { name: 'Bold' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add emoji' })).toBeNull()
  })

  it('makes the selected words bold, and plain again', async () => {
    const { editor, onMessageChange } = await renderStep()
    select(editor, 'park')
    await userEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(onMessageChange).toHaveBeenLastCalledWith(
      MESSAGE.replace('park', '𝗽𝗮𝗿𝗸'),
    )
    select(editor, '𝗽𝗮𝗿𝗸')
    await userEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(onMessageChange).toHaveBeenLastCalledWith(MESSAGE)
  })

  it('makes the selected words italic', async () => {
    const { editor, onMessageChange } = await renderStep()
    select(editor, 'Saturday')
    await userEvent.click(screen.getByRole('button', { name: 'Italic' }))
    expect(onMessageChange).toHaveBeenLastCalledWith(
      MESSAGE.replace('Saturday', '𝘚𝘢𝘵𝘶𝘳𝘥𝘢𝘺'),
    )
  })

  it('asks for a selection first', async () => {
    await renderStep()
    await userEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(screen.getByRole('status')).toHaveTextContent(SELECT_WORDS_ERROR)
  })

  it('refuses to style a locked line', async () => {
    const { editor, onMessageChange } = await renderStep()
    select(editor, 'STOP')
    await userEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(screen.getByRole('status')).toHaveTextContent(STYLE_LOCKED_ERROR)
    expect(onMessageChange).not.toHaveBeenCalled()
  })

  it('asks for a cursor before adding an emoji', async () => {
    const { onMessageChange } = await renderStep()
    await userEvent.click(screen.getByRole('button', { name: 'Add emoji' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Add 🌳' }))
    expect(screen.getByRole('status')).toHaveTextContent(PLACE_CURSOR_ERROR)
    expect(onMessageChange).not.toHaveBeenCalled()
  })

  it('adds an emoji at the cursor', async () => {
    const { editor, onMessageChange } = await renderStep()
    act(() => {
      editor.view.dom.dispatchEvent(new FocusEvent('focus'))
    })
    select(editor, 'park')
    act(() => {
      editor.commands.setTextSelection(editor.state.selection.to)
    })
    await userEvent.click(screen.getByRole('button', { name: 'Add emoji' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Add 🌳' }))
    expect(onMessageChange).toHaveBeenLastCalledWith(
      MESSAGE.replace('park', 'park🌳'),
    )
  })
})
