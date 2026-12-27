# Third-party code

Finansiap is [MIT licensed](LICENSE). This repository contains source code only. No built app is published.

## Included in this repository

| What | Files | License |
| --- | --- | --- |
| [Gradle wrapper](https://github.com/gradle/gradle) | `gradlew`, `gradlew.bat` and `gradle/wrapper/` in `apps/frontend/android` | Apache-2.0 |
| [Capacitor](https://github.com/ionic-team/capacitor) Android project template, modified | the rest of `apps/frontend/android`, except the app's own plugins, icons and colors | MIT |

These files keep their own licenses. The Gradle wrapper's license text is inside `gradle-wrapper.jar` (`META-INF/LICENSE`) and at <https://www.apache.org/licenses/LICENSE-2.0>. Capacitor's is [below](#capacitor-license).

## Downloaded when you build

These are not in the repository. `bun install` and Gradle fetch them, under their own licenses. Direct dependencies that end up in the app:

| Package | License |
| --- | --- |
| Capacitor (`@capacitor/*`) | MIT |
| React, React DOM | MIT |
| TanStack Query | MIT |
| Tailwind CSS | MIT |
| openapi-fetch | MIT |
| zod, zod-openapi | MIT |
| fflate | MIT |
| lucide-react | ISC, some icons MIT (Feather) |
| wouter | Unlicense |
| drizzle-orm | Apache-2.0 |
| pdfjs-dist | Apache-2.0 |
| PGlite | Apache-2.0 or PostgreSQL License |
| AndroidX | Apache-2.0 |

If you distribute an app you built, include the license notices of everything bundled in it, including indirect dependencies.

## Capacitor license

```text
MIT License

Copyright (c) 2017-present Drifty Co.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
