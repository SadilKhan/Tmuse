#!/usr/bin/env bash
CURRENT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
tmux source -F "$CURRENT_DIR/theme.conf"
flavor=$(tmux show-option -gqv @mytheme_flavor)
tmux set -g @mytheme_loaded "yes-$flavor"
