'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Extension, Node, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { EditorContent, useEditor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import StarterKit from '@tiptap/starter-kit'
import { Button, IconButton, Input, cn } from '@styleguide'
import {
  BoldIcon,
  ItalicIcon,
  Link2Icon,
} from '@styleguide/components/ui/icons'
import { noop } from './noop'

interface RichEditorProps {
  initialText?: string
  onChangeCallback?: (value: string, flag?: number) => void
  onTextLengthChange?: (length: number) => void
  ariaLabelledBy?: string
  // Renders the editor with a destructive border to flag a validation error.
  error?: boolean
  // Hides the formatting toolbar so the field behaves like a plain-text input.
  // The stored value is still HTML, so it stays readable/editable by surfaces
  // that keep the toolbar (e.g. the website / Pro-upgrade policy editor).
  hideToolbar?: boolean
  // Hard cap on typed text length. Enforced only for user edits, so pre-existing
  // longer content loaded into the editor is never silently truncated.
  maxLength?: number
}

const plainText = (doc: ProseMirrorNode, countImages = false) =>
  doc.textBetween(0, doc.content.size, '\n', (node) =>
    node.type.name === 'hardBreak' ? '\n' : countImages ? '\ufffc' : '',
  )

const EDITOR_SEED = 'richEditorSeed'
const TOOLBAR_KEY = 'richEditorToolbar'

const normalizeLegacyLists = (html: string) => {
  if (!html.includes('data-list=')) return html

  const { body } = new DOMParser().parseFromString(html, 'text/html')
  // Quill stores bullet and ordered items together in an <ol>. Tiptap uses
  // separate lists, so split the runs without touching the item contents.
  for (const list of body.querySelectorAll('ol')) {
    let run: HTMLOListElement | HTMLUListElement | undefined
    let previousTag: 'ol' | 'ul' | undefined
    const items = Array.from(list.children)
    if (!items.some((item) => item.getAttribute('data-list') === 'bullet')) {
      continue
    }
    for (const item of items) {
      const tag = item.getAttribute('data-list') === 'bullet' ? 'ul' : 'ol'
      if (!run || tag !== previousTag) {
        run = document.createElement(tag)
        list.before(run)
        previousTag = tag
      }
      run.append(item)
    }
    list.remove()
  }
  return body.innerHTML
}

const TextLimit = Extension.create<{ limit: () => number | undefined }>({
  name: 'richEditorTextLimit',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        filterTransaction: (transaction, state) => {
          const limit = this.options.limit()
          if (
            !limit ||
            !transaction.docChanged ||
            transaction.getMeta(EDITOR_SEED)
          ) {
            return true
          }
          const previousLength = plainText(state.doc, true).length
          return (
            plainText(transaction.doc, true).length <=
            Math.max(limit, previousLength)
          )
        },
      }),
    ]
  },
})

const InlineImage = Node.create({
  name: 'image',
  inline: true,
  group: 'inline',
  atom: true,
  addAttributes: () => ({
    src: { default: null },
    alt: { default: null },
    width: { default: null },
    height: { default: null },
  }),
  parseHTML: () => [
    {
      tag: 'img[src]',
      getAttrs: (element) => {
        const src = element.getAttribute('src')?.trim() ?? ''
        return /^(?:https?:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(
          src,
        )
          ? null
          : false
      },
    },
  ],
  renderHTML: ({ HTMLAttributes }) => ['img', HTMLAttributes],
})

const RichEditor = ({
  initialText = '',
  onChangeCallback = noop,
  onTextLengthChange,
  ariaLabelledBy,
  error = false,
  hideToolbar = false,
  maxLength,
}: RichEditorProps): React.JSX.Element => {
  const limit = useRef(maxLength)
  const [linkDraft, setLinkDraft] = useState<string | null>(null)
  const appliedSeed = useRef<string | null>(null)
  useEffect(() => {
    limit.current = maxLength
  }, [maxLength])

  const reportLength = useCallback(
    (editor: Editor) =>
      onTextLengthChange?.(plainText(editor.state.doc).trim().length),
    [onTextLengthChange],
  )

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, defaultProtocol: 'https' },
      }),
      InlineImage,
      TextLimit.configure({ limit: () => limit.current }),
    ],
    editorProps: {
      transformPastedHTML: normalizeLegacyLists,
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-invalid': String(error),
        ...(ariaLabelledBy ? { 'aria-labelledby': ariaLabelledBy } : {}),
        class:
          'wrap-anywhere whitespace-pre-wrap px-[15px] py-3 outline-none [&_a]:underline [&_blockquote]:border-s-2 [&_blockquote]:ps-3 [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-lg [&_ol]:list-decimal [&_ul]:list-disc [&_li]:ms-6',
      },
    },
    onUpdate: ({ editor }) => {
      onChangeCallback(editor.getHTML())
      reportLength(editor)
    },
  })

  useEffect(() => {
    if (!editor || appliedSeed.current === initialText) return
    appliedSeed.current = initialText
    // The website editor echoes edits back as initialText. Don't replace the
    // same document, since that would reset the selection and undo history.
    if (editor.getHTML() !== initialText) {
      editor
        .chain()
        .setMeta(EDITOR_SEED, true)
        .setMeta('addToHistory', false)
        .setContent(normalizeLegacyLists(initialText), { emitUpdate: false })
        .run()
    }
    reportLength(editor)
  }, [editor, initialText, reportLength])

  const saveLink = () => {
    if (!editor || linkDraft === null) return
    const value = linkDraft.trim()
    const chain = editor.chain().focus().extendMarkRange('link')
    if (!value) {
      chain.unsetLink().run()
    } else {
      const hasPort = /^(?:[a-z\d.-]+|\[[a-f\d:]+\]):\d+(?:[/?#]|$)/i.test(
        value,
      )
      const isRelative = /^(?:[/?#]|\.{1,2}\/)/.test(value)
      const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value)
      const href =
        isRelative || (hasScheme && !hasPort) ? value : `https://${value}`
      if (!chain.setLink({ href }).run()) return
    }
    setLinkDraft(null)
  }

  return (
    <div
      className={cn(
        'p-3 border rounded-lg',
        error ? 'border-destructive' : 'border-input',
      )}
      onBlur={(event) => {
        if (!editor || event.currentTarget.contains(event.relatedTarget)) return
        setLinkDraft(null)
        if (!hideToolbar) editor.commands.setMeta(TOOLBAR_KEY, 'hide')
        onChangeCallback(editor.getHTML(), 1)
        reportLength(editor)
      }}
    >
      <EditorContent editor={editor} />
      {editor && !hideToolbar && (
        <BubbleMenu
          editor={editor}
          pluginKey={TOOLBAR_KEY}
          className="z-40 flex items-center gap-1 rounded-md border border-border bg-card p-1 shadow-md"
        >
          {linkDraft === null ? (
            <>
              {(
                [
                  [
                    'Bold',
                    <BoldIcon key="bold" aria-hidden />,
                    () => editor.chain().focus().toggleBold().run(),
                  ],
                  [
                    'Italic',
                    <ItalicIcon key="italic" aria-hidden />,
                    () => editor.chain().focus().toggleItalic().run(),
                  ],
                  [
                    'Link',
                    <Link2Icon key="link" aria-hidden />,
                    () =>
                      setLinkDraft(
                        String(editor.getAttributes('link').href ?? ''),
                      ),
                  ],
                  [
                    'Heading 1',
                    'H1',
                    () =>
                      editor.chain().focus().toggleHeading({ level: 1 }).run(),
                  ],
                  [
                    'Heading 2',
                    'H2',
                    () =>
                      editor.chain().focus().toggleHeading({ level: 2 }).run(),
                  ],
                  [
                    'Quote',
                    '❝',
                    () => editor.chain().focus().toggleBlockquote().run(),
                  ],
                ] as const
              ).map(([label, icon, action]) => (
                <IconButton
                  key={label}
                  type="button"
                  size="small"
                  variant="ghost"
                  aria-label={label}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={action}
                >
                  {icon}
                </IconButton>
              ))}
            </>
          ) : (
            <>
              <Input
                aria-label="Link URL"
                placeholder="https://"
                value={linkDraft}
                autoFocus
                onChange={(event) => setLinkDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    if (event.key === 'Enter') saveLink()
                    else {
                      editor.commands.focus()
                      setLinkDraft(null)
                    }
                  }
                }}
              />
              <Button type="button" size="small" onClick={saveLink}>
                Save link
              </Button>
            </>
          )}
        </BubbleMenu>
      )}
    </div>
  )
}

export default RichEditor
