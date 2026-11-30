# Handout extraction accuracy

Live runs on 2026-12-01 reference date, 3 runs per handout (model: openai/gpt-oss-20b, temperature 0), calls spaced 30s apart so latency excludes rate-limit waits.
Truth files are hand-checked against each PDF's evaluation scheme. A TBA date counts as correct only if the extractor returns no date.

| Handout | Components | Found | Weightage correct | Date correct | Row fully correct | Extra rows | Weights sum to 100% | Wrong rows flagged by check | Correct rows falsely flagged | Failed calls | Avg latency |
|---|---|---|---|---|---|---|---|---|---|---|---|
| os-handout.pdf | 5 | 33% | 33% | 33% | 33% | 0 | 33% | 0/10 | 0/5 | 2/3 | 3409 ms |
| ppl-handout.pdf | 4 | 100% | 100% | 100% | 100% | 0 | 100% | - | 0/12 | 0/3 | 2323 ms |
| toc-handout.pdf | 5 | 67% | 67% | 67% | 67% | 0 | 67% | 0/5 | 0/10 | 1/3 | 8341 ms |
| sample-handout.pdf (placeholder) | 5 | 67% | 67% | 67% | 67% | 0 | 67% | 0/5 | 0/10 | 1/3 | 2428 ms |
| **All real handouts (3)** | 14 | 64% | 64% | 64% | 64% | 0 | 67% | 0/15 | 0/27 | 3/9 | 4510 ms |

## Errors
- os-handout.pdf: run 2: call failed (400 {"error":{"message":"Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",)
- os-handout.pdf: run 3: call failed (400 {"error":{"message":"max completion tokens reached before generating a valid document: the output was truncated to f)
- toc-handout.pdf: run 2: call failed (400 {"error":{"message":"max completion tokens reached before generating a valid document: the output was truncated to f)
- sample-handout.pdf (placeholder): run 3: call failed (400 {"error":{"message":"Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",)

