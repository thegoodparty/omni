import { describe, expect, it } from 'vitest'
import { answerReach } from 'app/dashboard/contacts/citizens-panel/components/panelCharts'
import {
  answerRow,
  areaHeadline,
  groupHeadline,
  groupRows,
} from './whoAnswered'

const TOTAL = 48

const area = (name: string, residents: number, answers: number) =>
  answerRow({
    key: name,
    label: `Around ${name}`,
    name: `Around ${name}`,
    districtShare: residents / 100,
    answerShare: answers / TOTAL,
    answers,
    answersTotal: TOTAL,
    respondents: TOTAL,
  })

const MAPLEWOOD = [
  area('Birch Ln', 5, 0),
  area('Main St', 10, 5),
  area('Cedar Ct', 4, 0),
  area('Orchard Way', 6, 1),
  area('Oak St', 8, 4),
  area('Maple Ave', 12, 14),
  area('Lincoln Park', 10, 9),
  area('Lincoln St', 8, 4),
  area('Spruce St', 3, 0),
  area('Elm St', 9, 3),
  area('Lakeview Dr', 8, 2),
  area('Willow Pl', 3, 0),
  area('Hillcrest Rd', 7, 2),
]

describe('answerReach', () => {
  it('calls an area too few to tell when it would expect under two answers', () => {
    expect(answerReach({ districtShare: 0.04, answers: 0, total: 48 })).toBe(
      'few',
    )
  })

  it('calls a gap under one and a half answers about right', () => {
    expect(answerReach({ districtShare: 0.1, answers: 4, total: 48 })).toBe(
      'met',
    )
  })

  it('calls under half of expected much less, and under 85% a bit less', () => {
    expect(answerReach({ districtShare: 0.06, answers: 1, total: 48 })).toBe(
      'low',
    )
    expect(answerReach({ districtShare: 0.12, answers: 4, total: 48 })).toBe(
      'short',
    )
  })

  it('calls more than its share about right or more', () => {
    expect(answerReach({ districtShare: 0.12, answers: 14, total: 48 })).toBe(
      'met',
    )
  })
})

describe('areaHeadline', () => {
  it('names where most answers came from, then the areas well under', () => {
    expect(areaHeadline(MAPLEWOOD)).toBe(
      'Most answers came from around Maple Ave and around Lincoln Park. Birch Ln and Orchard Way answered well under their share.',
    )
  })

  it('says every area is about right when none is under', () => {
    expect(
      areaHeadline([area('Maple Ave', 50, 24), area('Oak St', 50, 24)]),
    ).toBe(
      'Most answers came from around Maple Ave and around Oak St. Every area answered about its share or more.',
    )
  })

  it('names the areas with the most answers, even one under its share', () => {
    expect(
      areaHeadline([area('Main St', 60, 20), area('Oak St', 40, 28)]),
    ).toBe(
      'Most answers came from around Oak St and around Main St. Main St answered a bit under its share.',
    )
  })

  it('still says some areas are under when those areas have no name', () => {
    const unnamed = answerRow({
      key: 'tract-1',
      label: '',
      name: null,
      districtShare: 0.3,
      answerShare: 0,
      answers: 0,
      answersTotal: TOTAL,
      respondents: TOTAL,
    })
    expect(areaHeadline([unnamed, area('Oak St', 70, 48)])).toBe(
      'Most answers came from around Oak St. Some areas answered well under their share.',
    )
  })

  it('says it is too early when every area is too few to tell', () => {
    expect(areaHeadline([area('Maple Ave', 1, 0)])).toBe(
      'Too few answers yet to compare areas.',
    )
  })
})

describe('groupHeadline', () => {
  const rows = groupRows(
    [
      {
        group: 'age18to24',
        districtShare: 0.11,
        answerShare: 0,
        answers: 0,
        answersTotal: 48,
      },
      {
        group: 'age25to34',
        districtShare: 0.2,
        answerShare: 0.06,
        answers: 3,
        answersTotal: 48,
      },
      {
        group: 'age55to64',
        districtShare: 0.18,
        answerShare: 0.42,
        answers: 20,
        answersTotal: 48,
      },
      {
        group: 'women',
        districtShare: 0.52,
        answerShare: 0.65,
        answers: 31,
        answersTotal: 48,
      },
      {
        group: 'men',
        districtShare: 0.48,
        answerShare: 0.35,
        answers: 17,
        answersTotal: 48,
      },
      {
        group: 'white',
        districtShare: 0.69,
        answerShare: 0.94,
        answers: 45,
        answersTotal: 48,
      },
      {
        group: 'hispanic',
        districtShare: 0.06,
        answerShare: 0,
        answers: 0,
        answersTotal: 48,
      },
    ],
    (group) => group,
    48,
  )

  it('names who has not answered yet, then who answers leaned toward', () => {
    expect(groupHeadline(rows)).toBe(
      'No answers yet from people 18 to 24 or Hispanic or Latino residents. Answers leaned toward people 55 to 64 and white residents.',
    )
  })

  it('names a group a bit under its share when nothing else stands out', () => {
    const [row] = groupRows(
      [
        {
          group: 'men',
          districtShare: 0.5,
          answerShare: 20 / 48,
          answers: 20,
          answersTotal: 48,
        },
      ],
      (group) => group,
      48,
    )
    expect(groupHeadline([row!])).toBe('Men answered a bit under their share.')
  })

  it('reads counts from shares on results served before counts', () => {
    const [row] = groupRows(
      [{ group: 'women', districtShare: 0.5, answerShare: 0.2 }],
      (group) => group,
      20,
    )
    expect(row).toMatchObject({ answers: 4, total: 20, reach: 'low' })
  })
})
