import { describe, expect, it } from 'vitest'
import {
  isResultsInMessage,
  reportBackMessage,
  resultsInMessage,
} from '@goodparty_org/contracts'
import { resultsInTurn } from './resultsInTurn'

const user = (content: string) => ({ role: 'user', content })
const assistant = (content: string) => ({ role: 'assistant', content })

describe('resultsInTurn', () => {
  it('names every answered send the thread has not heard about', () => {
    const turn = resultsInTurn([user('Hi'), assistant('Hello')], [12, 7], null)
    expect(turn).toBe(resultsInMessage([7, 12]))
    expect(isResultsInMessage(turn ?? '')).toBe(true)
  })

  it('is null once every answered send was told', () => {
    const history = [user(resultsInMessage([7])), assistant('41 answered.')]
    expect(resultsInTurn(history, [7], null)).toBeNull()
  })

  it('leaves out a send a report back already walked through', () => {
    const history = [user(reportBackMessage(7)), assistant('Here is what...')]
    expect(resultsInTurn(history, [7, 9], null)).toBe(resultsInMessage([9]))
  })

  it('counts the send a results card opened before the read lists it', () => {
    expect(resultsInTurn([], [], 15)).toBe(resultsInMessage([15]))
    expect(resultsInTurn([], [15], 15)).toBe(resultsInMessage([15]))
  })

  it('reads only app turns as told, not a turn the official typed', () => {
    const history = [user('[Results in] outreach:7')]
    expect(resultsInTurn(history, [7], null)).toBe(resultsInMessage([7]))
  })

  it('is null with nothing answered', () => {
    expect(resultsInTurn([], [], null)).toBeNull()
  })
})
