# Handout extraction accuracy

Live runs on 2026-12-01 reference date, 3 runs per handout (model: openai/gpt-oss-120b, temperature 0), calls spaced 30s apart so latency excludes rate-limit waits.
Truth files are hand-checked against each PDF's evaluation scheme. A TBA date counts as correct only if the extractor returns no date.

| Handout | Components | Found | Weightage correct | Date correct | Row fully correct | Extra rows | Weights sum to 100% | Wrong rows flagged by check | Correct rows falsely flagged | Failed calls | Avg latency |
|---|---|---|---|---|---|---|---|---|---|---|---|
| os-handout.pdf | 5 | 100% | 100% | 100% | 100% | 0 | 100% | - | 0/15 | 0/3 | 4086 ms |
| ppl-handout.pdf | 4 | 100% | 100% | 100% | 100% | 0 | 100% | - | 0/12 | 0/3 | 5368 ms |
| toc-handout.pdf | 5 | 100% | 100% | 100% | 100% | 0 | 100% | - | 0/15 | 0/3 | 5051 ms |
| sample-handout.pdf (placeholder) | 5 | 100% | 100% | 100% | 100% | 0 | 100% | - | 0/15 | 0/3 | 4734 ms |
| **All real handouts (3)** | 14 | 100% | 100% | 100% | 100% | 0 | 100% | - | 0/42 | 0/9 | 4835 ms |

## Errors
- none
