import {
  type PeopleDbxStatementClient,
  requestAbortSignal,
} from '../databricks/peopleDbxStatement.client'
import { createBag } from '../databricks/databricksVoterSql.util'
import {
  peopleDataCallerSignal,
  PEOPLE_DATA_UNAVAILABLE,
  type PeopleDataScope,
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

export const readDistrictIssueSignals = async (
  client: Pick<PeopleDbxStatementClient, 'query'>,
  scope: PeopleDataScope,
  signal?: AbortSignal,
) => {
  const caller = peopleDataCallerSignal(signal, requestAbortSignal.getStore())
  caller?.throwIfAborted()
  if (!validPeopleDataScope(scope)) return PEOPLE_DATA_UNAVAILABLE
  const floor = scope.mode === 'win' ? 25 : 100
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
  try {
    const sql =
      `SELECT COUNT(*), ${aggregates.join(', ')} FROM ` +
      `${serverPeopleRelation(scope, bind)} AS scoped_people` +
      ` WHERE \`State\` = ${bind(scope.state)}` +
      ` AND \`${scope.districtType}\` = ${bind(scope.districtName)}` +
      " AND `Active` = 'A'"
    const { rows } = await client.query(
      { sql, params },
      {
        signal,
        rowLimit: 1,
        agentRead: true,
      },
    )
    caller?.throwIfAborted()
    const [row] = rows
    const total = Number(row?.[0])
    if (
      !row ||
      rows.length !== 1 ||
      row.length !== 1 + aggregates.length ||
      !Number.isSafeInteger(total) ||
      total < floor
    ) {
      return PEOPLE_DATA_UNAVAILABLE
    }
    const topics = TOPICS.flatMap((topic, i) => {
      const offset = 1 + i * 4
      const average = Number(row[offset])
      const coverage = Number(row[offset + 1])
      if (
        !Number.isFinite(average) ||
        average < 0 ||
        average > 100 ||
        !Number.isSafeInteger(coverage) ||
        coverage < floor ||
        coverage > total ||
        coverage / total < 0.8
      )
        return []
      const threshold = (value?: string | null): number | null => {
        const count = Number(value)
        return Number.isSafeInteger(count) &&
          count >= floor &&
          coverage - count >= floor
          ? count
          : null
      }
      const atLeast50 = threshold(row[offset + 2])
      const atLeast70 = threshold(row[offset + 3])
      const complete =
        atLeast50 !== null && atLeast70 !== null && atLeast70 <= atLeast50
      return [
        {
          topic,
          average: Math.round(average * 10) / 10,
          coverage,
          atLeast50: complete ? atLeast50 : null,
          atLeast70: complete ? atLeast70 : null,
        },
      ]
    })
    return topics.length > 0
      ? { ok: true as const, total, topics }
      : PEOPLE_DATA_UNAVAILABLE
  } catch {
    caller?.throwIfAborted()
    return PEOPLE_DATA_UNAVAILABLE
  }
}
