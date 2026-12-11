import { EventStreamCodec } from '@smithy/core/event-streams'

export const scannedPdfFixture = Buffer.from(
  'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4K' +
    'ZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50' +
    'IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAv' +
    'TWVkaWFCb3ggWzAgMCA2NCA2NF0gL0NvbnRlbnRzIDQgMCBSIC9SZXNvdXJjZXMgPDwg' +
    'L1hPYmplY3QgPDwgL1NjYW4gNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwg' +
    'L0xlbmd0aCAzMCA+PgpzdHJlYW0KcQo2NCAwIDAgNjQgMCAwIGNtCi9TY2FuIERvClEK' +
    'ZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9YT2JqZWN0IC9TdWJ0eXBl' +
    'IC9JbWFnZSAvV2lkdGggOCAvSGVpZ2h0IDggL0JpdHNQZXJDb21wb25lbnQgMSAvQ29s' +
    'b3JTcGFjZSAvRGV2aWNlR3JheSAvRmlsdGVyIC9BU0NJSUhleERlY29kZSAvTGVuZ3Ro' +
    'IDE4ID4+CnN0cmVhbQpGRkFBNTU4MUE1QTU4MUZGPgplbmRzdHJlYW0KZW5kb2JqCnhy' +
    'ZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAw' +
    'MDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDI0NCAwMDAw' +
    'MCBuIAowMDAwMDAwMzIzIDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNiAvUm9vdCAx' +
    'IDAgUiA+PgpzdGFydHhyZWYKNTA4CiUlRU9GCg==',
  'base64',
)

export const bedrockEventStream = (events: object[]) => {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const codec = new EventStreamCodec(
    (input: Uint8Array) => decoder.decode(input),
    (input: string) => encoder.encode(input),
  )
  const frames = events.map((event) =>
    codec.encode({
      headers: {
        ':message-type': { type: 'string', value: 'event' },
        ':event-type': { type: 'string', value: 'chunk' },
      },
      body: encoder.encode(
        JSON.stringify({
          bytes: Buffer.from(JSON.stringify(event)).toString('base64'),
        }),
      ),
    }),
  )
  return new Response(Buffer.concat(frames), {
    headers: { 'content-type': 'application/vnd.amazon.eventstream' },
  })
}
