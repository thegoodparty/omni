import { z } from 'zod'
import { defineTool } from '@/agents/tools/tool'
import type { DbxParam } from '@/peopleDb/databricks/databricksVoterSql.util'
import {
  PeopleDbxStatementClient,
  type PeopleDbxRows,
} from '@/peopleDb/databricks/peopleDbxStatement.client'
import {
  meetingBriefingDatabricksScope,
  meetingBriefingDatabricksTables,
} from './meetingBriefingScope'

// The constituent-sentiment mean, computed by the warehouse.
//
// The eval caught a run reporting `mean_score: 46` and `49` that its own
// decision trail admitted were "estimated" from threshold-count proportions —
// a figure nothing queried. A schema check cannot catch that: the number looks
// exactly like a real one. What can catch it is not letting the model type the
// number at all.
//
// So this tool is one fixed projection: `AVG(<column>)` over the run's own
// scope, and the model supplies only a column name from the catalog. There is
// no SQL, no count, no arithmetic, and no way to state a mean this did not
// return. The column allowlist is the instruction's inline catalog, so a
// column the briefing may cite is a column this will compute.
const MEAN_COLUMNS = [
  'hs_affordable_housing_gov_has_role',
  'hs_affordable_housing_gov_no_role',
  'hs_gentrification_support',
  'hs_gentrification_oppose',
  'hs_tax_cuts_support',
  'hs_tax_cuts_oppose',
  'hs_gas_tax_support',
  'hs_gas_tax_oppose',
  'hs_ideology_fiscal_conservative',
  'hs_ideology_fiscal_liberal',
  'hs_school_choice_support',
  'hs_school_choice_oppose',
  'hs_school_funding_more',
  'hs_school_funding_less',
  'hs_charter_schools_support',
  'hs_charter_schools_oppose',
  'hs_teachers_union_positive',
  'hs_teachers_union_negative',
  'hs_medicaid_expansion_support',
  'hs_medicaid_expansion_oppose',
  'hs_medicare_for_all_support',
  'hs_medicare_for_all_oppose',
  'hs_obamacare_aca_expand',
  'hs_obamacare_aca_protect',
  'hs_obamacare_aca_oppose',
  'hs_climate_change_believer',
  'hs_climate_change_nonbeliever',
  'hs_electric_vehicle_likely_buyer',
  'hs_electric_vehicle_not_likely',
  'hs_solar_panel_buyer_yes',
  'hs_solar_panel_buyer_no',
  'hs_pipeline_fracking_support',
  'hs_pipeline_fracking_oppose',
  'hs_green_new_deal_support',
  'hs_green_new_deal_oppose',
  'hs_mass_deportations_support',
  'hs_mass_deportations_oppose',
  'hs_mexican_wall_support',
  'hs_mexican_wall_oppose',
  'hs_illegal_imm_process_unfair',
  'hs_illegal_imm_undesirable',
  'hs_violent_crime_worried',
  'hs_violent_crime_not_worried',
  'hs_gun_control_support',
  'hs_gun_control_oppose',
  'hs_police_trust_yes',
  'hs_police_trust_no',
  'hs_death_penalty_support',
  'hs_death_penalty_oppose',
  'hs_abortion_pro_choice',
  'hs_abortion_pro_life',
  'hs_same_sex_marriage_support',
  'hs_same_sex_marriage_oppose',
  'hs_trans_athlete_yes',
  'hs_trans_athlete_no',
  'hs_dei_support',
  'hs_dei_oppose',
  'hs_religion_important',
  'hs_religion_not_important',
  'hs_regulations_too_harsh',
  'hs_regulations_good',
  'hs_capitalism_believe_sound',
  'hs_capitalism_believe_flawed',
  'hs_unions_beneficial',
  'hs_unions_not_beneficial',
  'hs_income_inequality_serious',
  'hs_income_inequality_no_issue',
  'hs_infrastructure_funding_fund_more',
  'hs_infrastructure_funding_enough_spent',
] as const

// The cell-size floor the other constituent tools hold: a district smaller than
// this is not reported rather than reported precisely.
const MIN_CELL_SIZE = 100

const sentimentMeanInput = z.object({
  column: z
    .string()
    .describe(
      'One column from the Step 6 inline catalog, e.g. hs_gun_control_support. The tool returns the average of that column over the run\u2019s own scope.',
    ),
})

export const sentimentMean = defineTool({
  description: `Compute the average of one cataloged constituent-sentiment column over this run's scope, in a single fixed query. Returns the mean on the 0-100 scale, the constituent count behind it, and the scope used. This is the only way to obtain a mean_score: report the value it returns, never an estimate, proportion or count-derived figure.`,
  input: sentimentMeanInput,
  readsWarehouse: true,
  execute: async ({ column }, ctx) => {
    if (!(MEAN_COLUMNS as readonly string[]).includes(column)) {
      return {
        ok: false,
        reason: 'unknown_column',
        detail: `"${column}" is not in the sentiment catalog; pick one from the Step 6 tables`,
      }
    }
    const scope = await meetingBriefingDatabricksScope(ctx)
    if (!scope) {
      return {
        ok: false,
        reason: 'no_scope',
        detail: 'this organization has no jurisdiction to scope the mean to',
      }
    }
    const tables = await meetingBriefingDatabricksTables(ctx)
    const table = tables[0]
    if (!table) {
      return {
        ok: false,
        reason: 'no_scope',
        detail: 'this organization has no people table to read',
      }
    }
    // The column is interpolated because SQL identifiers cannot be bound — and
    // it is one this module listed, never anything the model composed. Every
    // VALUE is bound: the state and district come from the authenticated
    // caller's org data, and a value is data, not a fragment of SQL.
    const params: DbxParam[] = [
      { name: 'state', value: scope.state, type: 'STRING' },
      ...(scope.district
        ? [
            {
              name: 'district',
              value: scope.district.value,
              type: 'STRING' as const,
            },
          ]
        : []),
    ]
    const where = [
      'Residence_Addresses_State = :state',
      ...(scope.district ? [`\`${scope.district.column}\` = :district`] : []),
      "Voters_Active = 'A'",
    ].join(' AND ')
    // `scored` counts the non-null cohort the AVG actually used: COUNT(*) can
    // be large while the scored cohort is one person, and a mean over one
    // person is that person's score.
    const sql =
      `SELECT ROUND(AVG(CAST(\`${column}\` AS DOUBLE)), 1) AS mean_score, ` +
      `COUNT(*) AS n, COUNT(\`${column}\`) AS scored ` +
      `FROM ${table} WHERE ${where}`

    const client = ctx.get(PeopleDbxStatementClient)
    const timeout = AbortSignal.timeout(30_000)
    const signal = AbortSignal.any([ctx.signal, timeout])
    if (ctx.signal.aborted) throw new Error('the run was stopped')
    let rows: PeopleDbxRows
    try {
      rows = await client.query({ sql, params }, { signal, rowLimit: 2 })
    } catch (error) {
      if (ctx.signal.aborted) throw error
      // No raw warehouse message: it can carry hostnames and schema paths into
      // the published artifact. The reason code is what the model acts on.
      return {
        ok: false,
        reason: timeout.aborted ? 'timeout' : 'query_failed',
      }
    }
    const [meanRaw, , scoredRaw] = rows.rows[0] ?? []
    const mean =
      meanRaw === null || meanRaw === undefined ? null : Number(meanRaw)
    const scored =
      scoredRaw === null || scoredRaw === undefined ? 0 : Number(scoredRaw)
    if (mean === null || !Number.isFinite(mean)) {
      return { ok: false, reason: 'no_column' }
    }
    // The floor holds the SCORED cohort, and the refusal carries no count:
    // returning "only 37 constituents" would itself publish the cell size the
    // floor exists to protect.
    if (scored < MIN_CELL_SIZE) {
      return { ok: false, reason: 'suppressed' }
    }
    return {
      ok: true,
      column,
      mean_score: mean,
      voter_count: scored,
      scope: scope.district ? 'district' : 'state',
    }
  },
})
