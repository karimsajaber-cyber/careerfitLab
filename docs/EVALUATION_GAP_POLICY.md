# Evaluation gap policy: cause, defensibility, closure, compensation, CV wording

Status: **PROVISIONAL** (`evaluation-policy.v2-draft`, `application-materials-audit.v2`). Every number below is an engineering default pending calibration on labelled outcomes. Sign-off: Karim + Nesma.

Everything here is deterministic. It's computed in `evaluationDecisionCore.ts` / `applicationMaterialsCore.ts` from validated Cycle 1 / Cycle 2 data. No AI text decides any of it.

## 1. Three separate questions about a gap

| Field | Question | Values |
|---|---|---|
| `gapCause` | Why does the gap exist? (years requirements only) | `WORK_UNDATED`, `WORK_DOMAIN_NOT_NAMED`, `WORK_TOO_SHORT`, `APPLIED_ONLY` |
| `closure.defensibility` | Can the candidate argue it **today** with existing proof? | `DEFENSIBLE` (approved compensation), `ARGUABLE` (Cycle 2 graded it transferable / compensable with real proof, but it is below the policy), `NOT_DEFENSIBLE` |
| `closure.path` + `learnable` | What actually closes it, and can learning close it? | `PROFILE_UPDATE` (state something true), `SKILL_BUILDING` (learnable), `CREDENTIAL` (learnable, slow), `EXPERIENCE_TIME` (**not** learnable: only time in a role), `NOT_CLOSEABLE` (proven barrier, personal circumstance, or Cycle 2 `NON_BRIDGEABLE`) |

Both `closure` and `gapCause` appear on every `gapAnalysis` entry and action item. Results stored before this change don't have them; the UI shows nothing for them.

## 2. Time-to-close vs. the application window

`evaluate-job-fit` accepts an optional `applicationWindowDays`. That's the number of whole days until the posting closes (0–365). The client computes it from the user's deadline; the server has no clock in Cycle 3. The field is validated before any quota or AI use, and it's part of the run's identity: a different window is a different run.

`closure.estimatedDays` is the estimated `{min, max}` number of calendar days to close the gap:

| Path | Days |
|---|---|
| `PROFILE_UPDATE` | 0–2 |
| `SKILL_BUILDING` | MINOR 7–21 · MODERATE 21–60 · CRITICAL 60–180 · language proficiency 90–365 |
| `CREDENTIAL` | certification 30–180 · license 90–365 · high school 180–730 · diploma 365–730 · bachelor 1095–1460 · master 365–730 · doctorate 1095–1825 |
| `EXPERIENCE_TIME` | verified shortfall in years × 365 |
| `NOT_CLOSEABLE` | none |

`closure.windowFit` compares the estimate with the window:
- `WITHIN_WINDOW`: max ≤ window.
- `TIGHT`: min ≤ window < max.
- `EXCEEDS_WINDOW`: min > window.
- `NOT_CLOSEABLE`: no estimate.
- `NO_WINDOW`: the caller gave no window.

`result.applicationWindow.notCloseableInWindowIds` lists the gaps that matter but can't close in time. A gap counts when it's uncompensated, isn't a barrier, is MODERATE / CRITICAL, and its fit is `EXCEEDS_WINDOW` / `NOT_CLOSEABLE`. Those gaps add a `NOT_CLOSEABLE_IN_WINDOW` reason. For `IMPROVE_FIRST`, the headline then says plainly that the posting is a longer-term target.

**The window never changes the decision code.** Whether it should (e.g. a new decision for "not realistic for this posting") is an open product question.

## 3. Experience compensation (replaces the fixed 75% rule)

v1 offset a years gap when compensation years reached **75% of minYears**, for every requirement. v2 accepts the gap when the shortfall left after compensation (`minYears − compensation years`) is within a tolerance set only by what the posting says:

```
allowed = clamp(minYears × (share[priority] + alternativeShare), minYearsShort, maxYearsShort[priority])
```

| | MANDATORY | PREFERRED | NICE_TO_HAVE |
|---|---|---|---|
| `share` | 0.20 | 0.35 | 0.50 |
| `maxYearsShort` (cap) | 1.5 | 2 | 3 |

- `alternativeShare`: +0.15 when the posting itself states an accepted alternative for the requirement (e.g. "or equivalent experience").
- `minYearsShort` (floor): 0.25 years (3 months).
- Barriers are never compensated.

Examples:
- 8 of 10 years, MANDATORY: 80%, so v1 offset it. It's still 2 years short, above the 1.5 cap, so v2 does not.
- 1.25 of 2 years: not offset for MANDATORY (0.4 allowed) or PREFERRED (0.7). Offset for NICE_TO_HAVE (1.0).

Each years compensation records `tolerance: { shortfallYears, allowedShortfallYears, postingStatesAlternative }`, and the grounding check refuses one whose shortfall exceeds its tolerance.

Unchanged: applied years are still credited at 0.5 / 0.75 / 1.0 (PROFESSIONAL / UNSPECIFIED / RELEVANT). An alternative the match cites still credits in full. Compensation is still never fulfillment.

**Assumptions we do *not* make** (they would need data we don't have):
- sector or employer norms (how flexible a given industry or employer is in practice);
- seniority conventions beyond the posting's own priority wording;
- anything the posting doesn't say: "flexibility" means only priority wording and stated alternatives.

## 4. Evidence-grounded CV wording

The materials audit already rejected unknown ids, unlinked or claim-only evidence, overstated coverage, capitalized or technical terms and numbers missing from the cited excerpt, and words of missing or unverified requirements.

v2 adds `unverified_posting_keyword`. It applies to every CV bullet and cover-letter body paragraph. A distinctive word from any requirement's text is allowed only when:
- the evidence that sentence cites uses it; or
- it's the wording of a requirement the evaluation verified as **MET** by that same evidence.

So a partial or offset requirement's wording can't be borrowed to match the posting. A user-supplied role or company name never exempts a CV bullet (letter paragraphs may name them).

- `ENFORCED`: the output is rejected.
- `SHADOW`: delivered and flagged.

The `WORK_DOMAIN_NOT_NAMED` cause no longer tells the user to insert the domain into their profile; it says "if that role really involved it, say so".

Not covered: synonyms and paraphrases a model could use for an unverified capability without using the posting's words. The fixed check can't see those; SHADOW-mode audit reports are where to measure it.
