# Evaluation gap policy: cause, defensibility, closure, compensation, CV wording

Status: **PROVISIONAL** (`evaluation-policy.v2-draft`, `application-materials-audit.v2`). Every number below is an engineering default pending calibration on labelled outcomes. Sign-off: Karim + Nesma.

Everything here is deterministic. It's computed in `evaluationDecisionCore.ts` / `applicationMaterialsCore.ts` from validated Cycle 1 / Cycle 2 data. No AI text decides any of it.

## 1. Three separate questions about a gap

| Field | Question | Values |
|---|---|---|
| `gapCause` | Why does the gap exist? (years requirements only) | `WORK_UNDATED`, `WORK_DOMAIN_NOT_NAMED`, `WORK_TOO_SHORT`, `APPLIED_ONLY` |
| `closure.defensibility` | Can the candidate argue it **today** with existing proof? | `DEFENSIBLE` (approved compensation), `ARGUABLE` (Cycle 2 graded it transferable / compensable with real proof, but it is below the policy), `NOT_DEFENSIBLE` |
| `closure.path` + `learnable` | What actually closes it, and can learning close it? | `PROFILE_UPDATE` (state something true), `SKILL_BUILDING` (learnable), `CREDENTIAL` (learnable, slow), `EXPERIENCE_TIME` (**not** learnable: only time in a role), `NOT_CLOSEABLE` (a proven barrier, or a personal circumstance: category `location` / `eligibility`, or `self_declaration` evidence) |

Both `closure` and `gapCause` appear on every `gapAnalysis` entry and action item. Results stored before this change don't have them; the UI shows nothing for them.

**Cycle 2 `NON_BRIDGEABLE` is not "unlearnable".** It means short, targeted effort won't close the gap before applying. For a skill, tool, language, or duty the path stays `SKILL_BUILDING` (`learnable: true`), on the next slower estimate: MINOR uses the MODERATE range, MODERATE the CRITICAL range. Only personal circumstances and proven barriers are `NOT_CLOSEABLE`. The readiness dimension still reads `NON_BRIDGEABLE` directly, so decisions without a window are unchanged.

**Closure text says what the profile actually shows** when a gap is `NOT_DEFENSIBLE`:

| Evidence on the gap | Opening sentence |
|---|---|
| status `UNKNOWN` | "Your profile doesn't say either way: this is unconfirmed, not a proven gap." |
| cited, none substantiated | "Your profile mentions this, but doesn't show it in use yet." (then: describe a real example) |
| some substantiated evidence | "Your profile shows part of this, but not enough to argue it yet." |
| nothing cited | "Nothing in your profile argues for this yet." |

The headline counts `UNKNOWN` items as details to confirm, separately from gaps that need work. Readiness follows the same rule: an `UNKNOWN` item adds no gap load, is never a critical gap, and is never listed by `HIGH_GAP_LOAD` / `LOW_FIT` / `CRITICAL_GAP`. It still blocks `READY_NOW` / `APPLY_NOW` when it is MANDATORY. Fit still credits it 0 (the profile does not show it), so it can lower Fit coverage. All counts agree in number ("1 more year", "1 day left"); Arabic uses the dual and the 3–10 plural.

**Posting details are not requirements, and they are never dropped.** Cycle 1 is told not to return pay offered, number of openings, the deadline, or how to apply. Cycle 3 reads them itself, with no AI step: each line of the job description that names one of these is listed word for word in `result.postingDetails` (`PAY_OFFERED`, `OPENINGS`, `DEADLINE`, `APPLICATION_METHOD`), in posting order, with list markers removed. A line Cycle 1 read as a requirement about the candidate (for example "prepare salary and payroll reports") is never listed. If Cycle 1 returns a non-barrier `other` requirement that is one of these anyway, it is set aside from every score, gap, reason, strength, screening check, and linked evidence, and recorded in `requirementIds` on its line (or listed by its excerpt). A labelled application step is set aside the same way even when Cycle 1 filed it as a `tool`, `skill` or `responsibility`. It qualifies only if all of these hold: its excerpt opens with the employer's own application label followed by punctuation ("How to apply:", "To apply,", "Application process:", "طريقة التقديم:", "للتقديم:"); Cycle 1's wording of it names a submission step (CV, portfolio, link, portal, send, submit…); and that wording names no qualification (degree, years, experience, certificate, licence, "must have", "required", or their Arabic equivalents). The check is per requirement, so on a mixed line ("How to apply: send your CV; a bachelor's degree is required") the CV step is set aside and the degree is still assessed. Education, experience, language, location and eligibility requirements are never set aside, and an `other` requirement whose wording names a qualification is never set aside as an application step. A duty that only mentions applying, or a label in the middle of a line, is not caught. A barrier is never set aside, so a real exclusion stays with Eligibility. The grounding check re-derives the list from the posting, rejects any line that is not the employer's words, and rejects a set-aside requirement that appears in any assessment.

## 2. Time-to-close vs. the application window

`evaluate-job-fit` accepts an optional `applicationWindowDays`. That's the number of whole days until the posting closes (0–365). The client computes it from the user's deadline; the server has no clock in Cycle 3. The field is validated before any quota or AI use, and it's part of the run's identity: a different window is a different run.

`closure.estimatedDays` is the estimated `{min, max}` number of calendar days to close the gap:

| Path | Days |
|---|---|
| `PROFILE_UPDATE` | 0–2 |
| `SKILL_BUILDING` | MINOR 7–21 · MODERATE 21–60 · CRITICAL 60–180 · language proficiency 90–365 (Cycle 2 `NON_BRIDGEABLE`: one severity slower) |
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

### The decision rule (minimal, only with a window)

The **decisive** gaps (`applicationWindow.decisiveGapIds`) are the **MANDATORY** ones among `notCloseableInWindowIds`. `applicationWindow.effect` says what they do to the decision:

| Decisive gaps | `effect` | Decision |
|---|---|---|
| none (or no window) | `NONE` | unchanged |
| at least one `NOT_DEFENSIBLE` | `IMPROVE_FIRST` | **IMPROVE_FIRST** |
| all `ARGUABLE` | `CAPPED_AT_CONDITIONS` | at most **APPLY_WITH_CONDITIONS** (no APPLY_NOW) |

- The rule only ever lowers a decision.
- It never produces `DO_NOT_APPLY`; that stays reserved for a proven barrier.
- It's applied after the existing rules: barrier → `DO_NOT_APPLY`, then severity / readiness → `IMPROVE_FIRST`.
- `TIGHT` (only the fast estimate fits) is not decisive.
- PREFERRED and NICE_TO_HAVE gaps are reported but never decisive.
- Compensated gaps are `DEFENSIBLE` and never listed.
- In practice `CAPPED_AT_CONDITIONS` rarely changes the code: APPLY_NOW already requires every open gap to be MINOR. It mostly changes the headline. `IMPROVE_FIRST` is the effect that moves real cases.
- The grounding check re-derives `applicationWindow` from the gap analysis, so the effect can't be softened.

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

### Claim meaning and scope

Keywords aren't enough: a sentence can stay on-topic and still claim more than its evidence. Every CV bullet, letter body paragraph and interview talking point is also checked against its **sources**: the cited excerpts, plus the wording of a requirement those excerpts prove MET (`claimMeaningIssues`, deterministic, no AI):

| Violation | Caught when the sentence… | Example against "building KoboToolbox survey forms and cleaning data in Excel" |
|---|---|---|
| `inflated_scope` | asserts authority (led, managed, supervised), ownership (owned, single-handedly, founded), seniority (senior, expert) or scale (organization-wide, national, every) that the sources don't | "**Led** the team building KoboToolbox survey forms…" |
| `unsupported_outcome` | asserts a result (improved, increased, reduced, saved, successfully…) that the sources don't | "…cleaned data in Excel, **improving data quality**." |
| `unsupported_paraphrase` | has at least 2 content words, and at least a third of its content, with no counterpart in the sources | "**Designed the monitoring framework and data quality strategy** using KoboToolbox." |

Details:
- **Counterpart:** the same word, the same root (cleaning / cleaned), or the same small paraphrase group (built ≈ created ≈ developed; wrote ≈ prepared ≈ drafted; BA ≈ bachelor's degree). Honest rewording passes.
- **Arabic:** the scope and outcome lexicons cover it (قدت، أدرت، أشرفت، تحسين، زيادة، توفير…), with clitics allowed.
- **No double-counting:** scope and outcome words are judged only by their own checks.
- **Allowed scope:** when the evidence itself states the scope ("Supervised 5 enumerators"), the matching claim ("Led 5 enumerators") passes.
- **Enforcement:** `ENFORCED` rejects; `SHADOW` flags.

**Limits:** it uses lexicons, not semantic understanding. Idioms outside the lexicon ("took charge of") pass, and a synonym outside the paraphrase groups can be flagged. The calibration harness prints such borderline cases. SHADOW-mode audit reports are where to measure both kinds of error before ENFORCED.

## 5. Calibration harness

`npm run calibrate:evaluation` (`scripts/runCalibrationCases.mjs`) runs realistic cases through the real cores. It checks the expected outcome of each, prints observations for review, and tunes nothing:

- **A:** strong fit with a minor gap inside the window.
- **B:** years shortfall near the tolerance boundary: 6 of 8 years MANDATORY vs PREFERRED, plus a 10-year sweep comparing v1 and v2.
- **C:** a learnable skill gap at 90 / 45 / 14 days.
- **D:** a non-closeable years gap with a short deadline.
- **E:** CV bullets: valid paraphrases vs unsupported paraphrase, inflated authority / scale / ownership, unsupported outcome.
