# Test result fixtures

Reports captured from real runs of the same seven tests (`source.test.ts.txt`: one passing, one
failing, one skipped, two `each` rows, one nested `describe`, one top-level test), read by
`tests/unit/tests-report.test.ts`.

| File               | Command                                                                         | Version       |
| ------------------ | ------------------------------------------------------------------------------- | ------------- |
| `vitest.json`      | `vitest run --reporter=json --outputFile=vitest.json`                           | vitest 5.1.2  |
| `vitest-junit.xml` | `vitest run --reporter=junit --outputFile=vitest-junit.xml`                     | vitest 5.1.2  |
| `jest.json`        | `jest --json --outputFile=jest.json`                                            | jest 30.5.2   |
| `jest-junit.xml`   | `JEST_JUNIT_ADD_FILE_ATTRIBUTE=true jest --reporters=jest-junit`                | jest-junit 16 |
| `bun-junit.xml`    | `bun test --reporter=junit --reporter-outfile=bun-junit.xml`                    | bun 1.4.3     |

The Jest run used a CommonJS copy of the tests (`require("./math.js")`, no imports). Only two
things were changed after capture: the absolute directory of the run is written `/work/repo/`,
and the host name `ci-runner`. Bun has no JSON reporter; it is read through JUnit.
