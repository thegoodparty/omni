import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'

// Null for a URL this API did not write: the expiry job calls the teardown
// on every draft row, including legacy ones whose image lives elsewhere, and
// a blind `replace` would hand S3 a whole URL as an object key. The Serve
// create takes `imageUrl` from the client, so the sweep needs the same guard
// before it reads an object.
export const keyFromAssetUrl = (imageUrl: string): string | null => {
  const prefix = `https://${ASSET_DOMAIN}/`
  return imageUrl.startsWith(prefix) ? imageUrl.slice(prefix.length) : null
}
