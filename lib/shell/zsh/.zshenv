# tmuse shell integration for zsh (loaded via ZDOTDIR, then hands back to your own config).
# Emits OSC 133 prompt/command marks, OSC 7 cwd and the command text, so tmuse can show
# exit-status badges, copy a command's output, jump between prompts and notify on finish.
if [[ -n "${TMUSE_ORIG_ZDOTDIR-}" ]]; then ZDOTDIR="$TMUSE_ORIG_ZDOTDIR"; else unset ZDOTDIR; fi
unset TMUSE_ORIG_ZDOTDIR
[[ -f "${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "${ZDOTDIR:-$HOME}/.zshenv"
if [[ -o interactive && -z "${TMUSE_NO_SHELL_INTEGRATION-}" ]]; then
  typeset -g _tmuse_ran=""
  _tmuse_precmd() {
    local ret=$?
    [[ -n "$_tmuse_ran" ]] && builtin printf '\e]133;D;%s\a' "$ret"
    _tmuse_ran=""
    builtin printf '\e]7;file://%s%s\a\e]133;A\a' "${HOST}" "${PWD}"
  }
  _tmuse_preexec() {
    _tmuse_ran=1
    builtin printf '\e]6973;cmd;%s\a\e]133;C\a' "$(builtin print -rn -- "$1" | command base64 | command tr -d '\n')"
  }
  typeset -ga precmd_functions preexec_functions
  precmd_functions=(_tmuse_precmd ${precmd_functions[@]})
  preexec_functions+=(_tmuse_preexec)
fi
