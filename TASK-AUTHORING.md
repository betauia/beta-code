# Writing good tasks and tests

A guide for whoever creates the competition's tasks in the admin panel (**Tasks** and **Tests** tabs). Good tests make the competition fair: a correct solution should always pass, and a wrong one should always fail.

## How the judge works

Knowing this avoids most surprises:

- **Language:** C++20, compiled with `g++ -std=c++20 -O2`. Compilation must finish within 20 seconds.
- **Input and output:** each test's *input* is given to the program on standard input (`cin`), and its standard output (`cout`) is compared with the test's *expected output*.
- **How output is compared:** exactly, character by character, except that Windows line endings are treated as normal ones and **whitespace at the very end of the output is ignored**. Spaces at the end of a line *inside* the output, extra blank lines in the middle, or a different number of spaces between values all count as wrong.
- **Limits per test:** 2 seconds, 256 MB of memory, no network, at most 20 MB of output.
- **Results players can get:** Accepted, Wrong Answer, Compile Error, Runtime Error (the program crashed, returned non-zero or ran out of memory), Time Limit Exceeded.
- **Order:** tests run in **alphabetical order of their names**. A crash or timeout stops the run at that test. For wrong answers, the first failing test in the order you *created* them is reported. Name tests so both orders agree (see below).
- **Data files:** a test can come with a data file (for example `data.csv`). It is placed next to the program, so the solution opens it by its plain name: `ifstream in("data.csv");`. Data files of visible tests are shown on the task page; data files of hidden tests are not.

## Visible (sample) tests and hidden tests

| | Visible test | Hidden test |
|---|---|---|
| What players see when they fail it | the input, the expected output and their own output (or the error) | only "Failed on a hidden test" |
| Purpose | explain the format, help players debug | check that the solution is really correct |

**Recommended per task:** 1 or 2 visible tests, then 3 to 8 hidden ones.

## A checklist for each task

1. **Describe the input and output format exactly.** "The first line has n. The second line has n integers separated by spaces. Print one number." Say whether the output ends with a newline (it doesn't matter to the judge, but players worry about it).
2. **State the limits in the description:** the largest n and the range of the values (for example `1 ≤ n ≤ 100 000`, values up to 10⁹). Players need this to choose `int` or `long long` and a fast enough approach.
3. **Make the answer unique.** The judge compares text exactly, so it cannot accept "any valid answer". If several answers are possible, say which one to print ("the smallest index", "in increasing order").
4. **Avoid floating-point output,** or demand a fixed format: "print the answer with exactly 2 decimals" (`printf("%.2f\n", x)`). Otherwise `0.1+0.2` printing `0.30000000000000004` fails.
5. **Add the edge cases** as hidden tests:
   - the smallest input (n = 1, an empty string, a single line),
   - the largest input (checks speed *and* overflow: sums that exceed 2³¹ need `long long`),
   - negative numbers and zero, if allowed,
   - duplicates, already sorted and reverse-sorted input,
   - for strings: spaces, upper and lower case, if they can appear.
6. **If speed matters,** add one large test where a slow approach (for example O(n²)) takes clearly longer than 2 seconds but the intended one takes well under a second. Measure it with **Try a Solution** (see below); don't guess.
7. **Name tests so they sort in the right order:** `01-sample`, `02-sample`, `03-edge-empty`, `04-negative`, `10-big`. Create them in that order too.
8. **Verify the task before the event:** on the **Tests** tab, use **Try a Solution** with a correct reference solution (must say *Accepted*), and ideally with a typical wrong one, for example one that uses `int` where `long long` is needed (must *not* pass). Admin runs never give anyone points.

## "Fix the bug" tasks

For tasks of type *Bug Fix*, the **code preview** is the starting code that appears in the editor: put the broken program there. Make sure that:

- the broken version **compiles** (unless finding a compile error is the point) and **fails at least one test**,
- the fixed version passes all tests (check both with **Try a Solution**),
- the bug is findable from the description and the visible tests.

## Points

Points are per task, given once, when a player's solution is first Accepted. A common scale is Easy 50, Medium 100, Hard 150 to 200. Players with the same points are ranked by **who reached that score first**, so the points also decide what is worth doing quickly.

## Common mistakes

| Mistake | What happens | Fix |
|---|---|---|
| Expected output has a trailing space on a line | Correct solutions get Wrong Answer | Remove it (only the very end of the output is trimmed) |
| Description doesn't give the limits | Players can't know they need `long long` or a faster approach | Always state them |
| Several correct answers exist | Some correct solutions fail | Say which answer to print |
| Only small tests | Slow or overflowing solutions pass | Add a big hidden test |
| Sample test is also the only test | Hard-coded answers pass | Add hidden tests |
| Test inputs edited after the event started | Earlier Accepted solutions are not re-checked | Finish and verify tests before the start |
