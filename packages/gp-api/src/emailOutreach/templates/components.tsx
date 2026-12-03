import {
  Body,
  Head,
  Heading,
  Html,
  Img,
  Link,
  Preview,
  Text,
} from '@react-email/components'
import type { ReactNode } from 'react'
import type { EmailThemeColors } from '@goodparty_org/contracts'
import {
  EMAIL_GOODPARTY_LOGO_URL,
  EMAIL_POSTAL_ADDRESS,
  EMAIL_VARIABLES,
} from './emailTemplate.const'
import { emailVariableToken } from './emailTemplate.const'
import type { EmailTemplateContext } from './emailTemplate.types'

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

const CARD_WIDTH = 600

// photo_letter's text column: the card less its 48px gutters.
export const LETTER_GUTTER = 48
const LETTER_COLUMN_WIDTH = CARD_WIDTH - 2 * LETTER_GUTTER

type Align = 'left' | 'center'

const PAD_CLASS = 'em-pad'
const PAGE_CLASS = 'em-page'

// bgcolor is a legacy attribute that email clients still honor and React's
// types omit.
const bgcolor = (color: string): { bgcolor: string } => ({ bgcolor: color })

// Clients that recolor emails in dark mode leave an element alone when it
// carries a solid bgcolor attribute plus a background-color in CSS, so every
// block below sets both, and the dark-mode media query repeats the light
// colors with !important for clients that honor it.
const darkModeCss = (colors: EmailThemeColors): string => {
  const rules: [string, string, string][] = [
    ['em-bg', 'background-color', colors.bg],
    ['em-card', 'background-color', colors.card],
    ['em-header', 'background-color', colors.header],
    ['em-rule', 'background-color', colors.rule],
    ['em-band', 'background-color', colors.band ?? colors.rule],
    ['em-divider', 'background-color', colors.divider],
    ['em-accent', 'background-color', colors.accent],
    ['em-cta', 'background-color', colors.cta],
    ['em-header-text', 'color', colors.headerText],
    ['em-headline', 'color', colors.headline],
    ['em-subheading', 'color', colors.subheading ?? colors.rule],
    ['em-body', 'color', colors.body],
    ['em-meta', 'color', colors.meta],
    ['em-cta-text', 'color', colors.ctaText],
    ['em-cta-link', 'color', colors.cta],
    ['em-accent-text', 'color', colors.accentText],
  ]
  const declarations = rules
    .map(
      ([name, property, value]) => `.${name}{${property}:${value} !important}`,
    )
    .join('')
  return `:root{color-scheme:light only;supported-color-schemes:light only}@media (prefers-color-scheme:dark){${declarations}}`
}

// On a phone the desktop gutters leave a column of about 270px, so padded
// blocks narrow theirs and the card runs edge to edge. Clients that drop
// media queries keep the desktop padding.
// photo_letter on a phone: the rounded card stays inset on the tint instead
// of running edge to edge. Added only for that layout, so the original
// presets' head is unchanged.
const LETTER_PAGE_CLASS = 'em-page-letter'
const LETTER_MOBILE_CSS = `@media only screen and (max-width:620px){.${LETTER_PAGE_CLASS}{padding-left:24px !important;padding-right:24px !important}}`
const MOBILE_CSS = `@media only screen and (max-width:620px){.${PAD_CLASS}{padding-left:20px !important;padding-right:20px !important}.${PAGE_CLASS}{padding-left:0 !important;padding-right:0 !important}}`

type BlockProps = {
  background: string
  className: string
  children?: ReactNode
  align?: Align
  padding?: string
  height?: number
  padClass?: string
  // Rounds the block's corners; only photo_letter's card passes it, so the
  // original presets keep their markup byte for byte.
  radius?: number
}

export const Block = ({
  background,
  className,
  children,
  align = 'left',
  padding = '0',
  height,
  padClass = PAD_CLASS,
  radius,
}: BlockProps) => (
  <table
    role="presentation"
    width="100%"
    cellPadding={0}
    cellSpacing={0}
    border={0}
    {...bgcolor(background)}
    className={className}
    style={{
      backgroundColor: background,
      width: '100%',
      ...(radius ? { borderRadius: radius } : {}),
    }}
  >
    <tbody>
      <tr>
        <td
          align={align}
          {...bgcolor(background)}
          className={padding === '0' ? className : `${className} ${padClass}`}
          height={height}
          style={{
            backgroundColor: background,
            padding,
            textAlign: align,
            ...(radius ? { borderRadius: radius } : {}),
            ...(height
              ? { height, lineHeight: `${height}px`, fontSize: 1 }
              : {}),
          }}
        >
          {children ?? (height ? <>&nbsp;</> : null)}
        </td>
      </tr>
    </tbody>
  </table>
)

// `background` is the page around the card: the theme's tint, or the card
// color for a layout that should read like a plain email.
export const EmailShell = ({
  colors,
  subject,
  previewText,
  background,
  children,
  cardRadius,
  belowCard,
}: {
  colors: EmailThemeColors
  subject: string
  previewText?: string
  background: 'bg' | 'card'
  children: ReactNode
  // photo_letter only: round the card and put the footer on the page under
  // it. Left out, the shell renders as it always has.
  cardRadius?: number
  belowCard?: ReactNode
}) => {
  const page = colors[background]
  const pageClass = background === 'bg' ? 'em-bg' : 'em-card'
  return (
    <Html lang="en">
      <Head>
        <meta name="color-scheme" content="light only" />
        <meta name="supported-color-schemes" content="light only" />
        <title>{subject}</title>
        <style>
          {darkModeCss(colors) +
            MOBILE_CSS +
            (cardRadius ? LETTER_MOBILE_CSS : '')}
        </style>
      </Head>
      {previewText ? <Preview>{previewText}</Preview> : null}
      <Body
        style={{
          margin: 0,
          padding: 0,
          backgroundColor: page,
          fontFamily: FONT_STACK,
        }}
        {...bgcolor(page)}
        className={pageClass}
      >
        <Block
          background={page}
          className={pageClass}
          padding="24px 12px"
          padClass={cardRadius ? LETTER_PAGE_CLASS : PAGE_CLASS}
        >
          <table
            role="presentation"
            width={CARD_WIDTH}
            cellPadding={0}
            cellSpacing={0}
            border={0}
            {...bgcolor(colors.card)}
            className="em-card"
            style={{
              width: '100%',
              maxWidth: CARD_WIDTH,
              backgroundColor: colors.card,
              margin: '0 auto',
              ...(cardRadius ? { borderRadius: cardRadius } : {}),
            }}
          >
            <tbody>
              <tr>
                <td
                  style={{
                    padding: 0,
                    ...(cardRadius ? { borderRadius: cardRadius } : {}),
                  }}
                >
                  {children}
                </td>
              </tr>
            </tbody>
          </table>
          {belowCard}
        </Block>
      </Body>
    </Html>
  )
}

export const EmailRule = ({
  colors,
  height,
}: {
  colors: EmailThemeColors
  height: number
}) => <Block background={colors.rule} className="em-rule" height={height} />

// Edge to edge across the card.
export const EmailFullImage = ({ url, alt }: { url: string; alt: string }) => (
  <Img
    src={url}
    alt={alt}
    width={String(CARD_WIDTH)}
    style={{
      display: 'block',
      width: '100%',
      maxWidth: CARD_WIDTH,
      height: 'auto',
    }}
  />
)

// Like a photo pasted into a normal email: padded and centered, narrower
// than the text column.
export const EmailInsetImage = ({ url, alt }: { url: string; alt: string }) => (
  <table
    role="presentation"
    width="100%"
    cellPadding={0}
    cellSpacing={0}
    border={0}
    style={{ width: '100%', margin: '8px 0 24px' }}
  >
    <tbody>
      <tr>
        <td align="center">
          <Img
            src={url}
            alt={alt}
            width="416"
            style={{
              display: 'block',
              width: '78%',
              maxWidth: 416,
              height: 'auto',
              margin: '0 auto',
              borderRadius: 4,
            }}
          />
        </td>
      </tr>
    </tbody>
  </table>
)

export const EmailHeading = ({
  colors,
  text,
  level,
  align = 'left',
  size,
}: {
  colors: EmailThemeColors
  text: string
  level: 1 | 2
  align?: Align
  size?: number
}) => {
  const fontSize = size ?? (level === 1 ? 28 : 21)
  return (
    <Heading
      as={level === 1 ? 'h1' : 'h2'}
      className={level === 1 ? 'em-headline' : 'em-subheading'}
      style={{
        margin: level === 1 ? '0 0 16px' : '28px 0 12px',
        color:
          level === 1 ? colors.headline : (colors.subheading ?? colors.rule),
        fontSize,
        lineHeight: `${Math.round(fontSize * 1.25)}px`,
        fontWeight: level === 1 ? 800 : 700,
        textAlign: align,
      }}
    >
      {text}
    </Heading>
  )
}

// A blank line in the text starts a new paragraph and a single line break a
// new line. `flush` drops the space under the last paragraph, for a layout
// whose container alone spaces its parts.
export const EmailParagraph = ({
  colors,
  text,
  align = 'left',
  fontSize = 16,
  lineHeight = 26,
  flush = false,
}: {
  colors: EmailThemeColors
  text: string
  align?: Align
  fontSize?: number
  lineHeight?: number
  flush?: boolean
}) => (
  <>
    {text
      .split(/\n{2,}/)
      .filter((paragraph) => paragraph.trim().length > 0)
      .map((paragraph, index, paragraphs) => (
        <Text
          key={index}
          className="em-body"
          style={{
            margin: flush && index === paragraphs.length - 1 ? 0 : '0 0 16px',
            color: colors.body,
            fontSize,
            lineHeight: `${lineHeight}px`,
            textAlign: align,
          }}
        >
          {paragraph.split('\n').map((line, lineIndex, lines) => (
            <span key={lineIndex}>
              {line}
              {lineIndex < lines.length - 1 ? <br /> : null}
            </span>
          ))}
        </Text>
      ))}
  </>
)

export const EmailButton = ({
  label,
  url,
  background,
  backgroundClass,
  textColor,
  textClass,
  align = 'left',
  large = false,
}: {
  label: string
  url: string
  background: string
  backgroundClass: string
  textColor: string
  textClass: string
  align?: Align
  large?: boolean
}) => (
  <table
    role="presentation"
    cellPadding={0}
    cellSpacing={0}
    border={0}
    // A table with align="left" floats, so text after the button would wrap
    // beside it. Left is the default anyway.
    align={align === 'center' ? 'center' : undefined}
    style={{ margin: align === 'center' ? '0 auto' : '8px 0 16px' }}
  >
    <tbody>
      <tr>
        <td
          align="center"
          {...bgcolor(background)}
          className={backgroundClass}
          style={{ backgroundColor: background, borderRadius: 6 }}
        >
          <Link
            href={url}
            className={textClass}
            style={{
              display: 'inline-block',
              padding: large ? '18px 40px' : '12px 24px',
              color: textColor,
              fontSize: large ? 19 : 15,
              fontWeight: 700,
              lineHeight: '22px',
              textDecoration: 'none',
            }}
          >
            {label}
          </Link>
        </td>
      </tr>
    </tbody>
  </table>
)

// The personal letter's button: outlined in the link color on the page
// color, so it reads as a button and still keeps the letter plain.
export const EmailOutlineButton = ({
  colors,
  label,
  url,
}: {
  colors: EmailThemeColors
  label: string
  url: string
}) => (
  <table
    role="presentation"
    cellPadding={0}
    cellSpacing={0}
    border={0}
    style={{ margin: '8px 0 16px' }}
  >
    <tbody>
      <tr>
        <td
          align="center"
          {...bgcolor(colors.card)}
          className="em-card"
          style={{
            backgroundColor: colors.card,
            border: `2px solid ${colors.cta}`,
            borderRadius: 6,
          }}
        >
          <Link
            href={url}
            className="em-cta-link"
            style={{
              display: 'inline-block',
              padding: '10px 22px',
              color: colors.cta,
              fontSize: 15,
              fontWeight: 700,
              lineHeight: '22px',
              textDecoration: 'none',
            }}
          >
            {label}
          </Link>
        </td>
      </tr>
    </tbody>
  </table>
)

export const EmailDivider = ({ colors }: { colors: EmailThemeColors }) => (
  <table
    role="presentation"
    width="100%"
    cellPadding={0}
    cellSpacing={0}
    border={0}
    style={{ width: '100%', margin: '12px 0 20px' }}
  >
    <tbody>
      <tr>
        <td
          {...bgcolor(colors.divider)}
          className="em-divider"
          height={1}
          style={{
            backgroundColor: colors.divider,
            height: 1,
            lineHeight: '1px',
            fontSize: 1,
          }}
        >
          &nbsp;
        </td>
      </tr>
    </tbody>
  </table>
)

// photo_letter's photo: the client crops it to 3:2, and it fills the text
// column with rounded corners.
export const EmailColumnImage = ({
  url,
  alt,
  href,
}: {
  url: string
  alt: string
  href?: string
}) => {
  const image = (
    <Img
      src={url}
      alt={alt}
      width={String(LETTER_COLUMN_WIDTH)}
      style={{
        display: 'block',
        width: '100%',
        maxWidth: LETTER_COLUMN_WIDTH,
        height: 'auto',
        borderRadius: 8,
      }}
    />
  )
  // Gmail opens an unlinked image on its own in a new tab; a photo linked to
  // the letter's button sends that click where the button goes instead.
  return href ? (
    <Link
      href={href}
      className="em-photo-link"
      style={{ display: 'block', textDecoration: 'none' }}
    >
      {image}
    </Link>
  ) : (
    image
  )
}

export const EmailLetterHeadline = ({
  colors,
  text,
}: {
  colors: EmailThemeColors
  text: string
}) => (
  <Heading
    as="h1"
    className="em-headline"
    style={{
      margin: 0,
      color: colors.headline,
      fontSize: 24,
      lineHeight: '29px',
      fontWeight: 600,
    }}
  >
    {text}
  </Heading>
)

// photo_letter's button: filled with the template color, white text, 16px
// semibold so a long label rarely wraps.
export const EmailFilledButton = ({
  colors,
  label,
  url,
}: {
  colors: EmailThemeColors
  label: string
  url: string
}) => (
  <table
    role="presentation"
    cellPadding={0}
    cellSpacing={0}
    border={0}
    align="center"
    style={{ margin: '0 auto' }}
  >
    <tbody>
      <tr>
        <td
          align="center"
          {...bgcolor(colors.cta)}
          className="em-cta"
          style={{ backgroundColor: colors.cta, borderRadius: 6 }}
        >
          <Link
            href={url}
            className="em-cta-text"
            style={{
              display: 'inline-block',
              padding: '12px 24px',
              color: colors.ctaText,
              fontSize: 16,
              fontWeight: 600,
              lineHeight: '24px',
              textDecoration: 'none',
            }}
          >
            {label}
          </Link>
        </td>
      </tr>
    </tbody>
  </table>
)

const lines = (text: string) =>
  text.split('\n').map((line, index, all) => (
    <span key={index}>
      {line}
      {index < all.length - 1 ? <br /> : null}
    </span>
  ))

// The sign-off: an optional signature image, the name, the office, then
// the profile link beside the GoodParty.org logo in the template color.
export const EmailSignature = ({
  colors,
  name,
  office,
  imageUrl,
  profileUrl,
}: {
  colors: EmailThemeColors
  name: string
  office: string
  imageUrl: string
  profileUrl: string
}) => (
  <>
    {imageUrl ? (
      <Img
        src={imageUrl}
        alt={name ? `${name}’s signature` : 'Signature'}
        height="64"
        style={{
          display: 'block',
          height: 64,
          width: 'auto',
          maxWidth: 224,
          margin: '0 0 4px',
        }}
      />
    ) : null}
    {name ? (
      <Text
        className="em-headline"
        style={{
          margin: '0 0 4px',
          color: colors.headline,
          fontSize: 16,
          lineHeight: '24px',
          fontWeight: 600,
        }}
      >
        {name}
      </Text>
    ) : null}
    {office ? (
      <Text
        className="em-body"
        style={{
          margin: '0 0 4px',
          color: colors.body,
          fontSize: 14,
          lineHeight: '20px',
        }}
      >
        {lines(office)}
      </Text>
    ) : null}
    {profileUrl ? (
      <table
        role="presentation"
        cellPadding={0}
        cellSpacing={0}
        border={0}
        style={{ margin: '8px 0 0' }}
      >
        <tbody>
          <tr>
            <td style={{ paddingRight: 4, verticalAlign: 'middle' }}>
              <Img
                src={EMAIL_GOODPARTY_LOGO_URL}
                alt="GoodParty.org"
                width="15"
                height="12"
                style={{ display: 'block', width: 15, height: 12 }}
              />
            </td>
            <td style={{ verticalAlign: 'middle' }}>
              <Link
                href={profileUrl}
                className="em-cta-link"
                style={{
                  color: colors.cta,
                  fontSize: 12,
                  lineHeight: '16px',
                  textDecoration: 'underline',
                }}
              >
                My public profile
              </Link>
            </td>
          </tr>
        </tbody>
      </table>
    ) : null}
  </>
)

export const EmailBodyBlock = ({
  colors,
  children,
  align = 'left',
  padding = '32px 32px 16px',
  radius,
}: {
  colors: EmailThemeColors
  children: ReactNode
  align?: Align
  padding?: string
  radius?: number
}) => (
  <Block
    background={colors.card}
    className="em-card"
    align={align}
    padding={padding}
    radius={radius}
  >
    {children}
  </Block>
)

// SES rewrites every link for click tracking unless the anchor carries
// ses:no-track; an unsubscribe is not a click. A spread, because JSX props
// can't name an attribute with a colon that the Link type doesn't declare.
const SES_NO_TRACK = { 'ses:no-track': '' }

export const EmailFooter = ({
  colors,
  context,
  align = 'left',
  onPage = false,
}: {
  colors: EmailThemeColors
  context: EmailTemplateContext
  align?: Align
  // photo_letter: off the card, on the page's tint, with no divider.
  onPage?: boolean
}) => {
  const textStyle = {
    margin: '0 0 8px',
    color: colors.meta,
    fontSize: 13,
    lineHeight: '20px',
    textAlign: align,
  }
  // On the tint the footer reads in body color: meta on bg falls below AA
  // on some themes (emailThemeContrast.test.ts). 12/16 with 4px between
  // lines, the agreed letter prototype's footer.
  const pageText = {
    ...textStyle,
    margin: '0 0 4px',
    fontSize: 12,
    lineHeight: '16px',
    color: colors.body,
  }
  const lines = (
    <>
      {context.paidForBy ? (
        <Text className="em-body" style={pageText}>
          {`Paid for by ${context.paidForBy}`}
        </Text>
      ) : null}
      <Text className="em-body" style={pageText}>
        {`You’re getting this email because you asked to hear from ${context.senderName}.`}
      </Text>
      <Text className="em-body" style={pageText}>
        {EMAIL_POSTAL_ADDRESS}
      </Text>
      <Text className="em-body" style={{ ...pageText, margin: 0 }}>
        <Link
          href={emailVariableToken(EMAIL_VARIABLES.unsubscribeUrl)}
          {...SES_NO_TRACK}
          className="em-body"
          style={{ color: colors.body, textDecoration: 'underline' }}
        >
          Unsubscribe
        </Link>
      </Text>
    </>
  )
  if (onPage)
    // The card's width and gutters, so the lines start where the letter's
    // text does; 48px above (the letter's own gutter), 8px below plus the
    // page's 24px.
    return (
      <table
        role="presentation"
        width={CARD_WIDTH}
        cellPadding={0}
        cellSpacing={0}
        border={0}
        style={{ width: '100%', maxWidth: CARD_WIDTH, margin: '0 auto' }}
      >
        <tbody>
          <tr>
            <td style={{ padding: 0 }}>
              <Block
                background={colors.bg}
                className="em-bg"
                align={align}
                padding={`${LETTER_GUTTER}px ${LETTER_GUTTER}px 8px`}
              >
                {lines}
              </Block>
            </td>
          </tr>
        </tbody>
      </table>
    )
  return (
    <>
      <Block background={colors.divider} className="em-divider" height={1} />
      <Block
        background={colors.card}
        className="em-card"
        align={align}
        padding="24px 32px 32px"
      >
        {context.paidForBy ? (
          <Text className="em-meta" style={textStyle}>
            {`Paid for by ${context.paidForBy}`}
          </Text>
        ) : null}
        <Text className="em-meta" style={textStyle}>
          {`You’re getting this email because you asked to hear from ${context.senderName}.`}
        </Text>
        <Text className="em-meta" style={textStyle}>
          {EMAIL_POSTAL_ADDRESS}
        </Text>
        <Text className="em-meta" style={{ ...textStyle, margin: 0 }}>
          <Link
            href={emailVariableToken(EMAIL_VARIABLES.unsubscribeUrl)}
            {...SES_NO_TRACK}
            className="em-meta"
            style={{ color: colors.meta, textDecoration: 'underline' }}
          >
            Unsubscribe
          </Link>
        </Text>
      </Block>
    </>
  )
}
