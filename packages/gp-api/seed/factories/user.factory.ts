import { User } from '../../src/generated/prisma'
import { faker } from '@faker-js/faker'
import { generateFactory } from './generate'
import {
  generateRandomPassword,
  hashPasswordSync,
} from '../../src/users/util/passwords.util'

export const userFactory = generateFactory<User>(() => {
  const firstName = faker.person.firstName()
  const lastName = faker.person.lastName()
  const name = `${firstName} ${lastName}`
  return {
    createdAt: new Date(),
    updatedAt: faker.date.anytime(),
    firstName,
    lastName,
    name,
    email: faker.internet.email({ provider: 'goodparty.org' }).toLowerCase(),
    password: hashPasswordSync(generateRandomPassword()),
    hasPassword: true,
    phone: faker.string.numeric({ length: 10, allowLeadingZeros: false }),
    zip: faker.location.zipCode(),
    metaData: {},
  }
})
