import { createBag } from '../databricks/databricksVoterSql.util'
import {
  peopleDataCallerSignal,
  PEOPLE_DATA_UNAVAILABLE,
  type PeopleDataReadArgs,
  readPeopleCount,
  reportPeopleDataReadFailure,
  runPeopleDataRead,
  serverPeopleRelation,
  validPeopleDataScope,
} from './peopleDataQuery'

const TOPICS = [
  'affordable_housing_gov_has_role',
  'affordable_housing_gov_no_role',
  'gentrification_support',
  'gentrification_oppose',
  'tax_cuts_support',
  'tax_cuts_oppose',
  'gas_tax_support',
  'gas_tax_oppose',
  'ideology_fiscal_conservative',
  'ideology_fiscal_liberal',
  'school_choice_support',
  'school_choice_oppose',
  'school_funding_more',
  'school_funding_less',
  'charter_schools_support',
  'charter_schools_oppose',
  'teachers_union_positive',
  'teachers_union_negative',
  'medicaid_expansion_support',
  'medicaid_expansion_oppose',
  'medicare_for_all_support',
  'medicare_for_all_oppose',
  'obamacare_aca_expand',
  'obamacare_aca_protect',
  'obamacare_aca_oppose',
  'climate_change_believer',
  'climate_change_nonbeliever',
  'electric_vehicle_likely_buyer',
  'electric_vehicle_not_likely',
  'solar_panel_buyer_yes',
  'solar_panel_buyer_no',
  'pipeline_fracking_support',
  'pipeline_fracking_oppose',
  'green_new_deal_support',
  'green_new_deal_oppose',
  'mass_deportations_support',
  'mass_deportations_oppose',
  'mexican_wall_support',
  'mexican_wall_oppose',
  'illegal_imm_process_unfair',
  'illegal_imm_undesirable',
  'violent_crime_worried',
  'violent_crime_not_worried',
  'gun_control_support',
  'gun_control_oppose',
  'police_trust_yes',
  'police_trust_no',
  'death_penalty_support',
  'death_penalty_oppose',
  'abortion_pro_choice',
  'abortion_pro_life',
  'same_sex_marriage_support',
  'same_sex_marriage_oppose',
  'trans_athlete_yes',
  'trans_athlete_no',
  'dei_support',
  'dei_oppose',
  'religion_important',
  'religion_not_important',
  'regulations_too_harsh',
  'regulations_good',
  'capitalism_believe_sound',
  'capitalism_believe_flawed',
  'unions_beneficial',
  'unions_not_beneficial',
  'income_inequality_serious',
  'income_inequality_no_issue',
  'infrastructure_funding_fund_more',
  'infrastructure_funding_enough_spent',
] as const

export const readDistrictIssueSignals = async (args: PeopleDataReadArgs) => {
  const { scope, logger, signal } = args
  const caller = peopleDataCallerSignal(signal)
  caller.throwIfAborted()
  if (!validPeopleDataScope(scope)) return PEOPLE_DATA_UNAVAILABLE
  const floor = scope.mode === 'win' ? 25 : 100
  const result = await runPeopleDataRead(args, caller, 'issue_signals', () => {
    const { bind, params } = createBag()
    const aggregates = TOPICS.flatMap((topic) => {
      const score = `try_cast(\`hs_${topic}\` AS DOUBLE)`
      return [
        `AVG(${score})`,
        `COUNT(${score})`,
        `COUNT_IF(${score} >= 50)`,
        `COUNT_IF(${score} >= 70)`,
      ]
    })
    const sql =
      `SELECT COUNT(*), ${aggregates.join(', ')} FROM ` +
      `${serverPeopleRelation(scope, bind)} AS scoped_people` +
      ` WHERE \`State\` = ${bind(scope.state)}` +
      ` AND \`${scope.districtType}\` = ${bind(scope.districtName)}` +
      " AND `Active` = 'A'"
    return { sql, params, rowLimit: 1 }
  })
  caller.throwIfAborted()
  if (!result.ok) return result
  const [row] = result.rows
  const total = readPeopleCount(row?.[0])
  const invalidShape = () =>
    reportPeopleDataReadFailure(logger, 'issue_signals', 'invalid_result_shape')
  if (
    !row ||
    result.rows.length !== 1 ||
    row.length !== 1 + TOPICS.length * 4 ||
    !Number.isSafeInteger(total)
  ) {
    return invalidShape()
  }
  if (total < floor) return PEOPLE_DATA_UNAVAILABLE
  const topics = []
  for (const [i, topic] of TOPICS.entries()) {
    const offset = 1 + i * 4
    const rawAverage = row[offset]
    const average = rawAverage?.trim() ? Number(rawAverage) : NaN
    const coverage = readPeopleCount(row[offset + 1])
    const atLeast50 = readPeopleCount(row[offset + 2])
    const atLeast70 = readPeopleCount(row[offset + 3])
    if (
      !Number.isSafeInteger(coverage) ||
      !Number.isSafeInteger(atLeast50) ||
      !Number.isSafeInteger(atLeast70) ||
      coverage > total ||
      atLeast50 > coverage ||
      atLeast70 > atLeast50 ||
      (coverage === 0
        ? rawAverage !== null
        : !Number.isFinite(average) || average < 0 || average > 100)
    ) {
      return invalidShape()
    }
    if (coverage < floor || coverage / total < 0.8) continue
    const complete = atLeast70 >= floor && coverage - atLeast50 >= floor
    topics.push({
      topic,
      average: Math.round(average * 10) / 10,
      coverage,
      atLeast50: complete ? atLeast50 : null,
      atLeast70: complete ? atLeast70 : null,
    })
  }
  return topics.length > 0
    ? { ok: true as const, total, topics }
    : PEOPLE_DATA_UNAVAILABLE
}
