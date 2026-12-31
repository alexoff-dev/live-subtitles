#!/bin/sh
# Runs the browser test on a hidden screen. Needs xvfb, openbox, xdotool and ImageMagick.
exec xvfb-run -a -s "-screen 0 1100x750x24" sh -c 'openbox & sleep 1; node test/e2e.mjs "$@"' sh "$@"
