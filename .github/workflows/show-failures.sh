#!/usr/bin/env bash
# Shows a failed test run on the GitHub run's page, as annotations: each failing test file or test
# (Vitest and Jest mark them FAIL, ×, ✕ or ●), then the end of the output, where both list the
# failures. Used by tests.yml after `npm test` fails; its output is the file given.
file="$1"
[ -f "$file" ] || exit 0

# Workflow commands: no colours, and % and line breaks escaped.
plain() { sed -e 's/\x1b\[[0-9;]*m//g' -e 's/\r$//'; }
escape() { plain | sed -e 's/%/%25/g' | awk 'BEGIN { ORS = "%0A" } { print }'; }

# GitHub shows at most 10 errors a step: 9 failures, then the end of the output.
plain < "$file" | grep -E '^\s*(FAIL|×|✕|●) ' | sort -u | head -n 9 | while IFS= read -r line; do
  echo "::error title=Failed::$(printf '%s\n' "$line" | escape)"
done
echo "::error title=End of the test output::$(tail -n 60 "$file" | escape)"
