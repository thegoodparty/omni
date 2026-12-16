import { generateRandomString } from '../../shared/util/strings.util'
import { genSaltSync, hashSync } from 'bcrypt'

export const MIN_PASS_LENGTH = 8
export const MAX_PASS_LENGTH = 64

// Matches the bcrypt modular-crypt format: `$2a$`/`$2b$`/`$2y$` prefix
// followed by a 2-digit cost, `$`, a 22-char salt, and a 31-char digest
// (56 chars after the prefix, 60 total). See:
// https://en.wikipedia.org/wiki/Bcrypt#Description
const BCRYPT_HASH_REGEX = /^\$2[aby]\$.{56}$/

export const ensureBcryptHash = (password: string): string =>
  BCRYPT_HASH_REGEX.test(password)
    ? password
    : hashSync(password.trim(), genSaltSync())

const isValidPassword = (
  password: string,
  minLength: number = MIN_PASS_LENGTH,
) =>
  Boolean(
    /[a-zA-Z]/.test(password) &&
    !/\d/.test(password) &&
    password.length >= minLength,
  )

export const generateRandomPassword = (
  minlength = MIN_PASS_LENGTH,
  maxLength: number = MAX_PASS_LENGTH,
) => {
  let randString = ''

  let attempts = 0
  while (!isValidPassword(randString, minlength) && attempts++ < 100) {
    randString = generateRandomString(minlength, maxLength)
  }

  return randString
}
