#!/bin/bash
# ~/.claude/statusline-command.sh
# Claude Code status line — global, runs on every prompt redraw.
# Keep expensive operations cached or avoided entirely.
#
# DEBUG: set CLAUDE_STATUSLINE_DEBUG=1 in your environment to dump the raw
# JSON from stdin to /tmp/claude_statusline_debug.json.  Then inspect with:
#   cat /tmp/claude_statusline_debug.json | jq .context_window

# ---------------------------------------------------------------------------
# GIT SEGMENT
# One git call covers: branch name, dirty flag, and ahead/behind vs upstream.
# Uses porcelain=v2 for machine-readable output (BSD & GNU compatible).
# ---------------------------------------------------------------------------
get_git_segment() {
    local current_dir="$1"
    cd "$current_dir" 2>/dev/null || return

    git -c core.fsmonitor= rev-parse --git-dir > /dev/null 2>&1 || return

    # Single call: porcelain=v2 -b gives branch + upstream tracking in header lines
    local git_status
    git_status=$(git -c core.fsmonitor= status -b --porcelain=v2 2>/dev/null)

    # Branch name (# branch.head <name> or "(detached)")
    local branch_name
    branch_name=$(printf '%s' "$git_status" | awk '/^# branch\.head / {print $3}')
    [ -z "$branch_name" ] && branch_name="detached"

    # Dirty check: any line not starting with '#' means a tracked or untracked change
    local is_dirty=""
    if printf '%s' "$git_status" | grep -qv '^#'; then
        is_dirty=1
    fi

    # Ahead/behind: "# branch.ab +A -B"  (only present when upstream exists)
    local ahead="" behind="" ab_segment=""
    local ab_line
    ab_line=$(printf '%s' "$git_status" | awk '/^# branch\.ab / {print $3, $4}')
    if [ -n "$ab_line" ]; then
        ahead=$(printf '%s' "$ab_line" | awk '{print $1}' | tr -d '+')
        behind=$(printf '%s' "$ab_line" | awk '{print $2}' | tr -d '-')
        # Only show if non-zero
        [ "$ahead" = "0" ] && ahead=""
        [ "$behind" = "0" ] && behind=""
        [ -n "$ahead" ]  && ab_segment="${ab_segment}\033[0;33m↑${ahead}\033[0m"
        [ -n "$behind" ] && ab_segment="${ab_segment}\033[0;33m↓${behind}\033[0m"
        [ -n "$ab_segment" ] && ab_segment=" ${ab_segment}"
    fi

    if [ -n "$is_dirty" ]; then
        printf "[\033[0;31m%s\033[0;33m*\033[0m%b]" "$branch_name" "$ab_segment"
    else
        printf "[\033[0;32m%s\033[0m%b]" "$branch_name" "$ab_segment"
    fi
}

# ---------------------------------------------------------------------------
# CONTEXT PROGRESS BAR SEGMENT
# Converts used_percentage into a compact Unicode block bar (10 cells).
# Shows how much context has been USED (filled = used, empty = free).
# Color thresholds (used %):
#   < 50%  → green
#   50–85% → yellow
#   > 85%  → red
# ---------------------------------------------------------------------------
get_progress_bar() {
    local used_pct="$1"
    [ -z "$used_pct" ] && return

    local used_int
    used_int=$(printf "%.0f" "$used_pct")

    # Build a 10-cell bar based on used percentage
    local total_cells=10
    local filled=$(( used_int * total_cells / 100 ))
    [ "$filled" -gt "$total_cells" ] && filled=$total_cells

    local bar=""
    local i=0
    while [ "$i" -lt "$filled" ]; do
        bar="${bar}█"
        i=$(( i + 1 ))
    done
    while [ "$i" -lt "$total_cells" ]; do
        bar="${bar}░"
        i=$(( i + 1 ))
    done

    if [ "$used_int" -ge 85 ]; then
        printf "\033[0;31m[%s] %d%%\033[0m" "$bar" "$used_int"
    elif [ "$used_int" -ge 50 ]; then
        printf "\033[0;33m[%s] %d%%\033[0m" "$bar" "$used_int"
    else
        printf "\033[0;32m[%s] %d%%\033[0m" "$bar" "$used_int"
    fi
}

# ---------------------------------------------------------------------------
# TOKEN USAGE LABEL SEGMENT
# Displays used/total tokens as "XXk/YYYk" or "X.Xk/Y.YM" etc.
# used_tokens is always derived from the authoritative used_percentage field:
#   used_tokens = round(used_percentage * context_window_size / 100)
# used_percentage is the exact value Claude Code uses for /context — no
# approximation prefix needed.  Silent when percentage or size are unavailable,
# or when the derived token count is still zero (fresh session).
# ---------------------------------------------------------------------------
format_token_count() {
    # Format a raw token count to a human-readable string with k/M suffix.
    # Formatting rules:
    #   < 100k  → one decimal place (e.g. 85500 → "85.5k", 8500 → "8.5k")
    #   100k–999k → whole k     (e.g. 200000 → "200k")
    #   1M–9.9M  → one decimal M (e.g. 1200000 → "1.2M")
    #   >= 10M  → whole M       (e.g. 12000000 → "12M")
    #   < 1000  → as it is      (e.g. 704 → "704")
    local n="$1"
    if [ "$n" -lt 1000 ]; then
        printf "%d" "$n"
    elif [ "$n" -ge 1000000 ]; then
        # Millions
        local whole=$(( n / 1000000 ))
        local frac=$(( (n % 1000000) / 100000 ))  # first decimal digit
        if [ "$whole" -lt 10 ]; then
            printf "%d.%dM" "$whole" "$frac"
        else
            printf "%dM" "$whole"
        fi
    elif [ "$n" -ge 100000 ]; then
        # 100k–999k: whole number of thousands
        local k=$(( (n + 500) / 1000 ))
        printf "%dk" "$k"
    else
        # Under 100k: one decimal place (e.g. 85500 → "85.5k", 8500 → "8.5k")
        local whole_k=$(( n / 1000 ))
        local frac_k=$(( (n % 1000) / 100 ))
        printf "%d.%dk" "$whole_k" "$frac_k"
    fi
}

get_token_label() {
    local total_tokens="$1"
    local used_pct="$2"

    # Require total_tokens to be a positive integer
    if [ -z "$total_tokens" ] || [ "$total_tokens" -le 0 ] 2>/dev/null; then
        return
    fi

    # used_percentage is the authoritative source — same value /context displays.
    if [ -z "$used_pct" ] || [ "$used_pct" = "null" ]; then
        return
    fi

    # Compute used_tokens from the authoritative percentage (integer arithmetic)
    local used_tokens
    used_tokens=$(( total_tokens * $(printf "%.0f" "$used_pct") / 100 ))

    # At session start percentage may round to 0 — nothing useful to render
    [ "$used_tokens" -le 0 ] && return

    local used_label
    local total_label
    used_label=$(format_token_count "$used_tokens")
    total_label=$(format_token_count "$total_tokens")

    # Dim cyan — visible but not competing with the progress bar
    printf "\033[2;36m%s/%s\033[0m" "$used_label" "$total_label"
}

# ---------------------------------------------------------------------------
# RESET TIME FORMATTER
# Converts an epoch-seconds reset into a short time:
#   within 24h → "1am" / "12:30pm"
#   beyond 24h → "Dec 10 10am"
# Rounded to the minute first, so a reset at 17:59:59 reads "6pm"; minutes
# only when they aren't :00.  BSD date (macOS): `date -r <epoch> "+<fmt>"`,
# which has no lowercase am/pm, so that is done here.  Silent when the epoch
# is empty or parsing fails.
# ---------------------------------------------------------------------------
format_reset_time() {
    local epoch="${1%.*}"
    { [ -z "$epoch" ] || [ "$epoch" = "null" ]; } && return
    case "$epoch" in *[!0-9]*) return ;; esac
    epoch=$(( (epoch + 30) / 60 * 60 ))
    local day hour min ap now
    IFS='|' read -r day hour min ap <<< "$(date -r "$epoch" '+%b %-d|%-I|%M|%p' 2>/dev/null)"
    [ -z "$hour" ] && return
    case "$ap" in AM) ap=am ;; PM) ap=pm ;; esac
    local out="$hour"
    [ "$min" != "00" ] && out="${hour}:${min}"
    out="${out}${ap}"
    now=$(date +%s)
    [ $(( epoch - now )) -gt 86400 ] && out="${day} ${out}"
    printf '%s' "$out"
}

# ---------------------------------------------------------------------------
# ISO-8601 → EPOCH SECONDS  (BSD/macOS date)
# The /api/oauth/usage endpoint returns resets_at as an ISO-8601 string like
# "2026-07-23T17:59:59.585244+00:00", whereas stdin gives epoch seconds.  BSD
# date parses neither the fractional seconds nor the colon in the offset, so
# take the leading 19 chars ("YYYY-MM-DDTHH:MM:SS") and parse them as UTC —
# every observed value is UTC.  Empty/null in → empty out (callers guard).
# ---------------------------------------------------------------------------
iso_to_epoch() {
    [ -z "$1" ] && return
    date -j -u -f "%Y-%m-%dT%H:%M:%S" "${1:0:19}" +%s 2>/dev/null
}

# ---------------------------------------------------------------------------
# SMALL FORMATTERS for the detail rows
#   commas 1049 → 1,049      fmt_duration_ms 438330681 → 5d 1h
#   clock_time <epoch> → 10:43am (BSD date; lowercase am/pm as above)
# ---------------------------------------------------------------------------
commas() {
    local n="$1"
    while [[ $n =~ ^([0-9]+)([0-9]{3}) ]]; do n="${BASH_REMATCH[1]},${BASH_REMATCH[2]}${n#${BASH_REMATCH[0]}}"; done
    printf '%s' "$n"
}

fmt_duration_ms() {
    local m=$(( ${1%.*} / 60000 ))
    if [ "$m" -ge 1440 ]; then printf '%dd %dh' $(( m / 1440 )) $(( m % 1440 / 60 ))
    elif [ "$m" -ge 60 ]; then printf '%dh %dm' $(( m / 60 )) $(( m % 60 ))
    else printf '%dm' "$m"
    fi
}

clock_time() {
    [ -z "$1" ] && return
    date -r "${1%.*}" "+%-I:%M%p" 2>/dev/null | sed 's/AM$/am/; s/PM$/pm/'
}

# ---------------------------------------------------------------------------
# TOTAL COST TRACKER  (today / this week, across sessions)
#
# Claude Code reports cost per session only (.cost.total_cost_usd, its own
# figure).  Every redraw adds how much THIS session's cost grew since its last
# redraw to an hourly bucket, in a small file shared by all sessions:
#   B <epoch>                    when counting began
#   S <session_id> <cost> <epoch> each session's last seen cost
#   H <YYYY-MM-DDTHH> <dollars>  spend per local hour
#   M <YYYY-MM-DDTHH> <model> <dollars>  the same, per model (the session's
#                                model at each redraw: a switch mid-turn is
#                                counted to the newer model)
# A session seen for the first time (or whose cost went down: a restart) only
# sets its baseline, so spend from before tracking is never guessed at.
# Buckets and sessions older than 14 days are dropped.  One awk pass; the same
# mkdir lock pattern as the usage cache — a redraw that loses the lock shows
# the totals without writing (its delta is counted on a later redraw).
# Sets COST_TODAY, COST_WEEK and COST_BEGIN (epoch), and COST_MODEL_NAMES /
# COST_MODEL_DOLLARS (this week, per model).  $3: the weekly window's start
# (epoch), else the last 7 days.  $4: the session's model (display name).
# ---------------------------------------------------------------------------
cost_file="${CLAUDE_STATUSLINE_COST_FILE:-$HOME/.claude/cache/statusline-cost.tsv}"

track_cost() {
    local sid="$1" cost="$2" week_start="$3" model
    model=$(printf '%s' "${4:-unknown}" | tr -cd '[:alnum:] ._()-' | cut -c1-32)
    COST_TODAY=""; COST_WEEK=""; COST_BEGIN=""; COST_MODEL_NAMES=(); COST_MODEL_DOLLARS=()
    [ -z "$sid" ] || [ -z "$cost" ] && return
    local now hour today
    read -r now hour today <<< "$(date "+%s %Y-%m-%dT%H %Y-%m-%d")"
    [ -z "$week_start" ] && week_start=$(( now - 7 * 86400 ))
    local week_hour keep_hour
    week_hour=$(date -r "$week_start" "+%Y-%m-%dT%H" 2>/dev/null)
    keep_hour=$(date -r $(( now - 14 * 86400 )) "+%Y-%m-%dT%H" 2>/dev/null)
    mkdir -p "$(dirname "$cost_file")" 2>/dev/null || return

    local lock="${cost_file}.lock" locked=0 lock_mtime
    if [ -d "$lock" ]; then
        lock_mtime=$(stat -f %m "$lock" 2>/dev/null || echo 0)
        [ $(( now - lock_mtime )) -gt 30 ] && rmdir "$lock" 2>/dev/null   # abandoned
    fi
    mkdir "$lock" 2>/dev/null && locked=1

    local src="$cost_file" tmp="${cost_file}.$$.tmp" out
    [ -f "$src" ] || src=/dev/null
    out=$(umask 077; awk -v sid="$sid" -v cost="$cost" -v now="$now" -v hour="$hour" -v today="$today" \
            -v wk="$week_hour" -v keephour="$keep_hour" -v keep=$(( now - 14 * 86400 )) \
            -v write="$locked" -v tmp="$tmp" -v model="$model" '
        BEGIN { FS = OFS = "\t" }
        $1 == "B" { begin = $2; next }
        $1 == "S" { if ($2 == sid) { last = $3; seen = 1 } else if ($4 + 0 >= keep) s[$2] = $3 OFS $4; next }
        $1 == "H" { if ($2 >= keephour) h[$2] += $3; next }
        $1 == "M" { if ($2 >= keephour) m[$2 SUBSEP $3] += $4; next }
        END {
            if (begin == "") begin = now
            if (seen && cost + 0 > last + 0) { h[hour] += cost - last; m[hour SUBSEP model] += cost - last }
            for (k in h) { if (substr(k, 1, 10) == today) t += h[k]; if (k >= wk) w += h[k] }
            for (k in m) { split(k, part, SUBSEP); if (part[1] >= wk) mw[part[2]] += m[k] }
            if (write == "1") {
                print "B", begin > tmp
                for (k in s) print "S", k, s[k] > tmp
                print "S", sid, cost, now > tmp
                for (k in h) printf "H\t%s\t%.6f\n", k, h[k] > tmp
                for (k in m) { split(k, part, SUBSEP); printf "M\t%s\t%s\t%.6f\n", part[1], part[2], m[k] > tmp }
                close(tmp)
            }
            printf "%.2f %.2f %s\n", t, w, begin
            for (k in mw) printf "%s\t%.2f\n", k, mw[k]
        }' "$src" 2>/dev/null)
    if [ "$locked" = "1" ]; then
        [ -s "$tmp" ] && mv -f "$tmp" "$cost_file" 2>/dev/null
        rm -f "$tmp" 2>/dev/null
        rmdir "$lock" 2>/dev/null
    fi
    read -r COST_TODAY COST_WEEK COST_BEGIN <<< "$(printf '%s\n' "$out" | head -1)"
    local m_line m_n m_d
    while IFS=$'\t' read -r m_n m_d; do
        [ -n "$m_n" ] && { COST_MODEL_NAMES+=("$m_n"); COST_MODEL_DOLLARS+=("$m_d"); }
    done <<< "$(printf '%s\n' "$out" | tail -n +2)"
}

# A model family's colour (256-colour): Opus orchid, Sonnet blue, Haiku
# green, Fable orange, anything else grey.
model_color() {
    case "$1" in
        *[Oo]pus*)   printf '\033[38;5;177m' ;;
        *[Ss]onnet*) printf '\033[38;5;75m' ;;
        *[Hh]aiku*)  printf '\033[38;5;114m' ;;
        *[Ff]able*)  printf '\033[38;5;214m' ;;
        *)           printf '\033[38;5;245m' ;;
    esac
}

# ---------------------------------------------------------------------------
# ROWS UNDER THE FIRST ONE — two columns: limits on the left, money on the
# right, joined by a dim │.  Cells are built with real ESC bytes and printed
# with %s.
#
# A bar is 10 cells, no brackets: ▆ for used, a dim ▁ for free.  ▆ stops short
# of the top of the line, so bars on neighbouring rows don't merge into one
# slab.  Colour by how much is used:  < 50% green, 50–84% yellow, ≥ 85% red.
# ---------------------------------------------------------------------------
shopt -s extglob
E=$'\033'
C_RESET="${E}[0m"; C_DIM="${E}[2m"; C_LABEL="${E}[0;37m"; C_TRACK="${E}[38;5;240m"
C_GREEN="${E}[0;32m"; C_YELLOW="${E}[0;33m"; C_RED="${E}[0;31m"; C_CYAN="${E}[0;36m"

# "Context  ▆▆▆▁▁▁▁▁▁▁  30%  <detail>" — the label padded to $4 (labels are
# ASCII, so printf's byte padding is right), the percentage right-aligned so
# details start at one column.  Silent when there is no percentage.
meter_cell() {
    local label="$1" pct="$2" detail="$3" label_w="${4:-${#1}}"
    { [ -z "$pct" ] || [ "$pct" = "null" ]; } && return
    local used filled i=0 bar="" track="" color
    used=$(printf "%.0f" "$pct")
    filled=$(( (used * 10 + 50) / 100 ))
    [ "$filled" -gt 10 ] && filled=10
    [ "$filled" -lt 0 ] && filled=0
    while [ "$i" -lt "$filled" ]; do bar="${bar}▆"; i=$(( i + 1 )); done
    while [ "$i" -lt 10 ]; do track="${track}▁"; i=$(( i + 1 )); done
    if [ "$used" -ge 85 ]; then color="$C_RED"
    elif [ "$used" -ge 50 ]; then color="$C_YELLOW"
    else color="$C_GREEN"; fi
    printf '%s%-*s%s%s%s%s%s%s%5s%s' "$C_LABEL" "$label_w" "$label" "$C_RESET" \
        "$color" "$bar" "$C_TRACK" "$track" "$color" "${used}%" "$C_RESET"
    [ -n "$detail" ] && printf '  %s' "$detail"
}

# Width on screen, in characters: colour codes stripped, multi-byte glyphs
# (▆ │ · −) counted once.  bash 3.2 counts characters only under a UTF-8
# locale, set for this function alone.
vis_width() {
    local LC_ALL=en_US.UTF-8
    local s="${1//${E}\[*([0-9;])m/}"
    printf '%s' "${#s}"
}

# Prints LEFT and RIGHT side by side: each left cell padded to the widest,
# then "  │ ", then the right cell.  Rows past the right column's end print the
# left cell alone; rows past the left column's end print blanks, then the
# right cell.  No right cells, no divider.  When the terminal is known to be
# narrower than both columns ($COLUMNS > 0), the left rows print, then the
# right rows.
print_columns() {
    local n_left=${#LEFT[@]} n_right=${#RIGHT[@]} left_w=0 right_w=0 w i rows
    local -a widths; widths=()
    i=0
    while [ "$i" -lt "$n_left" ]; do
        w=$(vis_width "${LEFT[$i]}"); widths+=("$w")
        [ "$w" -gt "$left_w" ] && left_w=$w
        i=$(( i + 1 ))
    done
    i=0
    while [ "$i" -lt "$n_right" ]; do
        w=$(vis_width "${RIGHT[$i]}"); [ "$w" -gt "$right_w" ] && right_w=$w
        i=$(( i + 1 ))
    done

    local cols="${COLUMNS:-0}"
    case "$cols" in ''|*[!0-9]*) cols=0 ;; esac
    if [ "$n_right" -eq 0 ] || [ "$n_left" -eq 0 ] || \
       { [ "$cols" -gt 0 ] && [ "$cols" -lt $(( left_w + 4 + right_w )) ]; }; then
        for i in "${LEFT[@]}" "${RIGHT[@]}"; do printf '%s\n' "$i"; done
        return
    fi

    rows=$n_left; [ "$n_right" -gt "$rows" ] && rows=$n_right
    i=0
    while [ "$i" -lt "$rows" ]; do
        if [ "$i" -ge "$n_right" ]; then
            printf '%s\n' "${LEFT[$i]}"
        elif [ "$i" -lt "$n_left" ]; then
            printf '%s%*s  %s│%s %s\n' "${LEFT[$i]}" $(( left_w - ${widths[$i]} )) '' "$C_DIM" "$C_RESET" "${RIGHT[$i]}"
        else
            printf '%*s  %s│%s %s\n' "$left_w" '' "$C_DIM" "$C_RESET" "${RIGHT[$i]}"
        fi
        i=$(( i + 1 ))
    done
}

# ---------------------------------------------------------------------------
# PER-MODEL USAGE CACHE  (/api/oauth/usage)
#
# Claude Code's stdin payload carries only .rate_limits.five_hour and
# .rate_limits.seven_day.  Per-model ("weekly_scoped") windows — Fable today,
# possibly Opus/Sonnet later — exist only on the OAuth usage endpoint.  We
# fetch them out-of-band into a small on-disk cache and render from the cache.
#
# HARD RULE: the render path NEVER makes a network call.  refresh_usage_cache
# forks a detached child that repopulates the cache for the NEXT redraw, so a
# slow or hung API can never stall the statusline.  A cold start therefore
# shows no per-model row; it appears on a following redraw.
#
# Disable entirely with CLAUDE_STATUSLINE_NO_FETCH=1.
# ---------------------------------------------------------------------------
usage_cache="${CLAUDE_STATUSLINE_USAGE_CACHE:-$HOME/.claude/cache/statusline-usage.json}"

refresh_usage_cache() {
    [ "${CLAUDE_STATUSLINE_NO_FETCH:-0}" = "1" ] && return
    command -v curl >/dev/null 2>&1 || return
    command -v jq   >/dev/null 2>&1 || return

    local now mtime=0
    now=$(date +%s)
    [ -f "$usage_cache" ] && mtime=$(stat -f %m "$usage_cache" 2>/dev/null || echo 0)
    # Fresh enough — skip.  Once the cache exists, the touch below advances its
    # mtime and subsequent redraws bail here; the lock below is what handles the
    # cold-start burst where the file does not yet exist.
    [ $(( now - mtime )) -lt 60 ] && return

    mkdir -p "$(dirname "$usage_cache")" 2>/dev/null || return

    # Reap an abandoned lock before contending for it.  The refresher runs in
    # this script's process group and macOS has no setsid(1) to escape it, so a
    # group-kill from Claude Code can orphan the lock; without this, per-model
    # rows would freeze permanently once that happens.  A real fetch finishes in
    # well under 10s, so 120s means "abandoned".
    local lock="${usage_cache}.lock" lock_mtime=0
    if [ -d "$lock" ]; then
        lock_mtime=$(stat -f %m "$lock" 2>/dev/null || echo 0)
        [ $(( now - lock_mtime )) -gt 120 ] && rmdir "$lock" 2>/dev/null
    fi

    # Atomic test-and-set — the only one bash 3.2 on macOS gives us (no flock).
    # Exactly one invocation wins the mkdir; every other concurrent redraw bails.
    # This bounds the cold-start herd (N terminals sharing one cache file) to a
    # single curl, which a plain mtime touch cannot: on a cold cache all racers
    # read mtime=0 and pass the staleness check before any of them touches.
    mkdir "$lock" 2>/dev/null || return

    # touch (not truncate): resets the 60s TTL clock immediately, while
    # PRESERVING the last good body for rendering.  A failed fetch leaves the
    # touched file in place → 60s backoff with no retry code, and the previous
    # good data keeps rendering meanwhile.
    touch "$usage_cache" 2>/dev/null

    # The three redirections below are LOAD-BEARING, not cosmetic.  Claude Code
    # reads this script's stdout through a pipe; a background child that
    # inherits it holds that pipe open until it exits, blocking the reader for
    # the full curl timeout (measured ~3.3s vs ~0.26s).  Do not remove any of
    # </dev/null >/dev/null 2>&1.
    # NOTE: the lock is released by an explicit rmdir at the end of this block,
    # NOT an EXIT trap — bash 3.2 does not fire EXIT traps for a backgrounded
    # brace group.  The block is linear with no early exits, so the final rmdir
    # always runs on the normal path; the 120s reaper above covers a hard kill.
    {
        umask 077   # the cache derives from an authenticated response
        creds=$(security find-generic-password -s "Claude Code-credentials" -w 2>/dev/null)
        token=$(printf '%s' "$creds" | jq -r '.claudeAiOauth.accessToken // empty' 2>/dev/null)
        # expiresAt is in MILLISECONDS.  If the token is expired, skip the call
        # — do NOT attempt an OAuth refresh here: that would race Claude Code's
        # own refresh and can invalidate the live session.  A stale token just
        # yields no per-model rows until Claude Code renews it.
        exp=$(printf '%s' "$creds" | jq -r '.claudeAiOauth.expiresAt // empty' 2>/dev/null)
        if [ -n "$exp" ] && [ "$exp" -lt "$(( $(date +%s) * 1000 ))" ] 2>/dev/null; then
            token=""
        fi
        unset creds
        # Atomic publish: same-filesystem temp + rename, so a concurrent reader
        # sees either the whole old file or the whole new one, never a torn write.
        [ -n "$token" ] && curl -sf --max-time 5 --connect-timeout 3 \
            -H "Authorization: Bearer $token" \
            -H "anthropic-beta: oauth-2025-04-20" \
            "https://api.anthropic.com/api/oauth/usage" \
            -o "${usage_cache}.$$.tmp" \
            && mv -f "${usage_cache}.$$.tmp" "$usage_cache"
        rm -f "${usage_cache}.$$.tmp" 2>/dev/null
        rmdir "$lock" 2>/dev/null   # release the fetch lock (see NOTE above)
    } </dev/null >/dev/null 2>&1 &
}

# ---------------------------------------------------------------------------
# LANGUAGE / FRAMEWORK SEGMENT
# Detection order (first match wins, no deep recursion):
#   JS/TS  → package.json  → Node version + package manager (npm/yarn/pnpm/bun)
#   Go     → go.mod        → go <version>, optional framework (gin/echo/fiber/chi)
#   C#/.NET → *.csproj / *.sln / global.json → dotnet <version>, optional framework
# Falls through silently when none match.
# ---------------------------------------------------------------------------
get_lang_segment() {
    local current_dir="$1"

    # ---- JS / TS ----
    local dir="$current_dir"
    local found_pkg=""
    while [ "$dir" != "/" ] && [ "${#dir}" -ge "${#HOME}" ]; do
        if [ -f "$dir/package.json" ]; then
            found_pkg="$dir"
            break
        fi
        dir=$(dirname "$dir")
    done

    if [ -n "$found_pkg" ]; then
        local pm="npm"
        [ -f "$found_pkg/pnpm-lock.yaml" ] && pm="pnpm"
        [ -f "$found_pkg/bun.lockb" ]      && pm="bun"
        [ -f "$found_pkg/bun.lock" ]       && pm="bun"
        [ -f "$found_pkg/yarn.lock" ]      && pm="yarn"

        local node_ver=""
        if [ -f "$found_pkg/.nvmrc" ]; then
            node_ver=$(cat "$found_pkg/.nvmrc" 2>/dev/null | tr -d '[:space:]')
            node_ver="v${node_ver#v}"
        elif command -v node > /dev/null 2>&1; then
            node_ver=$(node --version 2>/dev/null)
        fi

        if [ -n "$node_ver" ]; then
            printf "\033[0;33m%s\033[2m/%s\033[0m" "$node_ver" "$pm"
        else
            printf "\033[0;33m%s\033[0m" "$pm"
        fi
        return
    fi

    # ---- Go ----
    if [ -f "$current_dir/go.mod" ]; then
        local go_ver=""
        go_ver=$(awk '/^go[[:space:]]/ {print $2; exit}' "$current_dir/go.mod" 2>/dev/null)

        local framework=""
        # Detect common frameworks from require lines in go.mod
        if grep -q 'github\.com/gin-gonic/gin' "$current_dir/go.mod" 2>/dev/null; then
            framework="gin"
        elif grep -q 'github\.com/labstack/echo' "$current_dir/go.mod" 2>/dev/null; then
            framework="echo"
        elif grep -q 'github\.com/gofiber/fiber' "$current_dir/go.mod" 2>/dev/null; then
            framework="fiber"
        elif grep -q 'github\.com/go-chi/chi' "$current_dir/go.mod" 2>/dev/null; then
            framework="chi"
        fi

        if [ -n "$go_ver" ] && [ -n "$framework" ]; then
            printf "\033[0;36mgo %s\033[2m/%s\033[0m" "$go_ver" "$framework"
        elif [ -n "$go_ver" ]; then
            printf "\033[0;36mgo %s\033[0m" "$go_ver"
        else
            printf "\033[0;36mgo\033[0m"
        fi
        return
    fi

    # ---- C# / .NET ----
    # Check for .csproj, .sln, or global.json in current_dir only (no deep recursion)
    local dotnet_marker=""
    local csproj_file=""
    csproj_file=$(ls "$current_dir"/*.csproj 2>/dev/null | head -1)
    [ -n "$csproj_file" ] && dotnet_marker="$csproj_file"
    [ -z "$dotnet_marker" ] && ls "$current_dir"/*.sln > /dev/null 2>&1 && dotnet_marker="sln"
    [ -z "$dotnet_marker" ] && [ -f "$current_dir/global.json" ] && dotnet_marker="$current_dir/global.json"

    if [ -n "$dotnet_marker" ]; then
        # Try to get dotnet version from global.json first, then running binary
        local dotnet_ver=""
        if [ -f "$current_dir/global.json" ]; then
            dotnet_ver=$(jq -r '.sdk.version // empty' "$current_dir/global.json" 2>/dev/null)
        fi
        if [ -z "$dotnet_ver" ] && command -v dotnet > /dev/null 2>&1; then
            dotnet_ver=$(dotnet --version 2>/dev/null)
        fi

        # Detect framework from .csproj Sdk attribute or PackageReference
        local framework=""
        if [ -n "$csproj_file" ] && [ -f "$csproj_file" ]; then
            if grep -qi 'Sdk="Microsoft\.NET\.Sdk\.Web"' "$csproj_file" 2>/dev/null; then
                framework="ASP.NET Core"
            elif grep -qi 'Sdk="Microsoft\.NET\.Sdk\.BlazorWebAssembly"\|Blazor' "$csproj_file" 2>/dev/null; then
                framework="Blazor"
            elif grep -qi 'Microsoft\.Maui' "$csproj_file" 2>/dev/null; then
                framework="MAUI"
            fi
        fi

        if [ -n "$dotnet_ver" ] && [ -n "$framework" ]; then
            printf "\033[0;35mdotnet %s\033[2m/%s\033[0m" "$dotnet_ver" "$framework"
        elif [ -n "$dotnet_ver" ]; then
            printf "\033[0;35mdotnet %s\033[0m" "$dotnet_ver"
        else
            printf "\033[0;35mdotnet\033[0m"
        fi
        return
    fi
}

# ---------------------------------------------------------------------------
# AWS PROFILE SEGMENT
# Zero-cost: reads $AWS_PROFILE / $AWS_VAULT env vars already in environment.
# $AWS_VAULT takes precedence (it implies an active session via aws-vault).
# ---------------------------------------------------------------------------
get_aws_segment() {
    local profile=""
    if [ -n "$AWS_VAULT" ]; then
        profile="$AWS_VAULT"
    elif [ -n "$AWS_PROFILE" ]; then
        profile="$AWS_PROFILE"
    fi
    [ -z "$profile" ] && return
    printf "\033[0;33m☁ %s\033[0m" "$profile"
}

# ---------------------------------------------------------------------------
# EFFORT LEVEL SEGMENT
# Source priority:
#   1. JSON payload — probes .effort, .effort_level, .model.effort,
#      .model.effort_level, .config.effort (first non-null wins).
#   2. Fallback: ~/.claude/settings.json → .effortLevel
#   3. Silent when neither source provides a value.
# Color: \033[2;35m  dim magenta — visually groups with the bright-magenta
# model bracket without competing for attention.
# ---------------------------------------------------------------------------
get_effort_segment() {
    local json_input="$1"
    local effort=""

    # Probe JSON candidates in priority order
    effort=$(printf '%s' "$json_input" | jq -r '
        .effort.level //
        .effort_level //
        .model.effort.level //
        .model.effort //
        .model.effort_level //
        .config.effort //
        empty' 2>/dev/null)

    # Fallback to settings.json when JSON payload has no effort field
    if [ -z "$effort" ]; then
        local settings="$HOME/.claude/settings.json"
        if [ -f "$settings" ]; then
            effort=$(jq -r '.effortLevel // empty' "$settings" 2>/dev/null)
        fi
    fi

    [ -z "$effort" ] && return
    printf "\033[2;35m[%s]\033[0m" "$effort"
}

# ---------------------------------------------------------------------------
# OPTIONAL: kubectl context  — DISABLED by default (slow ~150ms on macOS).
# Uncomment the body below and comment-out the early return to enable.
# Results are cached for 10s to /tmp/claude_statusline_kube_ctx.
# ---------------------------------------------------------------------------
get_kube_segment() {
    return  # remove this line to enable kubectl context display

    local cache_file="/tmp/claude_statusline_kube_ctx"
    local now
    now=$(date +%s)
    local cache_age=0
    if [ -f "$cache_file" ]; then
        # BSD stat (macOS): -f %m gives mtime as epoch seconds
        local mtime
        mtime=$(stat -f %m "$cache_file" 2>/dev/null || echo 0)
        cache_age=$(( now - mtime ))
    fi
    local ctx=""
    if [ "$cache_age" -lt 10 ] && [ -f "$cache_file" ]; then
        ctx=$(cat "$cache_file" 2>/dev/null)
    else
        ctx=$(kubectl config current-context 2>/dev/null)
        printf '%s' "$ctx" > "$cache_file" 2>/dev/null
    fi
    [ -z "$ctx" ] && return
    printf " \033[0;36mK8s:%s\033[0m" "$ctx"
}

# ---------------------------------------------------------------------------
# PARSE STDIN JSON (single read, reused for all fields)
# ---------------------------------------------------------------------------
input=$(cat)

if [ "${CLAUDE_STATUSLINE_DEBUG:-0}" = "1" ]; then
    printf '%s' "$input" > /tmp/claude_statusline_debug.json 2>/dev/null
fi

current_dir=$(printf '%s' "$input" | jq -r '.workspace.current_dir // ""')
model_name=$(printf '%s' "$input"  | jq -r '.model.display_name // ""')
output_style=$(printf '%s' "$input" | jq -r '.output_style.name // ""')

# Context window fields
# used_percentage / remaining_percentage: pre-calculated by Claude Code (0-100 or null)
used_pct=$(printf '%s' "$input"      | jq -r '.context_window.used_percentage // empty')
remaining_pct=$(printf '%s' "$input" | jq -r '.context_window.remaining_percentage // empty')
# Derive used_pct from remaining_pct when only the latter is present
if [ -z "$used_pct" ] && [ -n "$remaining_pct" ]; then
    used_pct=$(awk "BEGIN {printf \"%.2f\", 100 - $remaining_pct}")
fi

# context_window_size: maximum tokens for this model (e.g. 200000 for Claude 3/3.5)
ctx_size=$(printf '%s' "$input" | jq -r '.context_window.context_window_size // empty')

# Rate-limit burn windows — mirror what /usage displays
#   five_hour : rolling 5-hour session cap (resets on the hour)
#   seven_day : rolling 7-day all-models cap
# resets_at is an epoch-seconds timestamp; format_reset_time renders it.
# Fields are only populated after the first API response and only for Pro/Max
# subscribers; absent values fall through silently via the bar getter.
rl_5h_pct=$(printf '%s'   "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
rl_5h_reset=$(printf '%s' "$input" | jq -r '.rate_limits.five_hour.resets_at       // empty')
rl_7d_pct=$(printf '%s'   "$input" | jq -r '.rate_limits.seven_day.used_percentage // empty')
rl_7d_reset=$(printf '%s' "$input" | jq -r '.rate_limits.seven_day.resets_at       // empty')

# Session details for the rows below, one jq call.  Joined with \x1f, not a
# tab: read collapses runs of IFS whitespace, which would shift empty fields.
IFS=$'\x1f' read -r ctx_in_tokens last_out_tokens last_cache_read last_cache_write \
    pc_warm pc_expires pc_requests pc_misses pc_recache \
    cost_usd cost_wall_ms cost_api_ms lines_added lines_removed session_id <<< "$(printf '%s' "$input" | jq -r '[
        .context_window.total_input_tokens, .context_window.total_output_tokens,
        .context_window.current_usage.cache_read_input_tokens, .context_window.current_usage.cache_creation_input_tokens,
        .prompt_cache.warm, .prompt_cache.expires_at, .prompt_cache.requests, .prompt_cache.misses, .prompt_cache.recache_tokens_if_cold,
        .cost.total_cost_usd, .cost.total_duration_ms, .cost.total_api_duration_ms, .cost.total_lines_added, .cost.total_lines_removed,
        .session_id
    ] | map(if . == null then "" else tostring end) | join("\u001f")' 2>/dev/null)"

# Fallback to pwd if current_dir not provided
[ -z "$current_dir" ] && current_dir=$(pwd)

# ---------------------------------------------------------------------------
# ASSEMBLE SEGMENTS WITH GRAY DIVIDERS
# Strategy: collect each segment's text into an array, then join with dividers.
# Each getter emits ONLY its content — no leading/trailing spaces.
# The assembly loop injects " \033[0;90m|\033[0m " between non-empty segments.
# This guarantees no orphan dividers when optional segments are suppressed.
# ---------------------------------------------------------------------------

DIV=" \033[0;90m|\033[0m "

# 1. user@dir  (bold cyan user, bold blue dir, zsh-style ~ for $HOME)
# Printed as the LEADING token — no divider before or after it.
# All subsequent segments are joined with " | " and appended with a plain space.
user=$(whoami)
display_dir="${current_dir/#$HOME/~}"
user_dir=$(printf "\033[1;36m%s@\033[1;34m%s\033[0m" "$user" "$display_dir")

segments=()

# 2. Git branch + dirty flag + ahead/behind arrows
git_segment=$(get_git_segment "$current_dir")
[ -n "$git_segment" ] && segments+=("$git_segment")

# 3. Model name  [magenta bold]
if [ -n "$model_name" ]; then
    segments+=("$(printf "\033[1;35m[%s]\033[0m" "$model_name")")
fi

# 3b. Effort level  [dim magenta] — immediately after model, before progress bar
effort_segment=$(get_effort_segment "$input")
[ -n "$effort_segment" ] && segments+=("$effort_segment")

# 4–5. The context bar and its token count have their own row below
#      ("Current session (context)"), above the weekly limits.

# 6. Language / framework segment  (JS/TS, Go, or C#/.NET — silent fallthrough)
lang_segment=$(get_lang_segment "$current_dir")
[ -n "$lang_segment" ] && segments+=("$lang_segment")

# 7. AWS profile (only when $AWS_PROFILE or $AWS_VAULT is set)
aws_segment=$(get_aws_segment)
[ -n "$aws_segment" ] && segments+=("$aws_segment")

# 8. Output style  (only when non-default / non-empty)
if [ -n "$output_style" ] && [ "$output_style" != "default" ] && [ "$output_style" != "Default" ]; then
    segments+=("$(printf "\033[2m[%s]\033[0m" "$output_style")")
fi

# kubectl context  (disabled; see get_kube_segment above to enable)
# kube_segment=$(get_kube_segment)
# [ -n "$kube_segment" ] && segments+=("$kube_segment")

# Print user@dir as the leading token, then join remaining segments with " | ".
# A plain space (no divider) separates user@dir from whatever comes first.
printf "%s" "$user_dir"
if [ "${#segments[@]}" -gt 0 ]; then
    # Build joined string for all subsequent segments
    joined=""
    first=1
    for seg in "${segments[@]}"; do
        if [ "$first" = "1" ]; then
            joined="$seg"
            first=0
        else
            joined="${joined}$(printf "%b" "$DIV")${seg}"
        fi
    done
    printf " %b" "$joined"
fi

printf "\n"

# ---------------------------------------------------------------------------
# CONTINUATION LINES — limits and money, in two columns (see print_columns)
# Claude Code renders each newline in statusline stdout as its own row.  Any
# cell whose data is unavailable is simply left out.
# ---------------------------------------------------------------------------

# Per-model rows come from the cached /api/oauth/usage response, not stdin.
# Forks a background refresh when the cache is stale; never blocks this redraw.
refresh_usage_cache

# Extract each per-model ("weekly_scoped") window as  name<TAB>percent<TAB>reset.
#   * limits[] uses the field `percent`; the top-level windows use `utilization`.
#   * Only weekly_scoped is read — session/weekly_all duplicate the stdin rows
#     above, and stdin is fresher, so this can never double-render.
#   * The display_name != null guard is REQUIRED: without it a missing name
#     collapses the array via `// 0` and shifts every column left.
#   * percent is null until a window is first touched; render that as 0% (// 0).
#   * The 4th column is the model's share of the weekly limit, in percent, from
#     weekly_scoped_shares (matched by the limit's index in limits[]); 0 = none.
#   * The 5th is how much of the WHOLE week (all models) the model has used
#     (used_percent_of_weekly), Anthropic's own figure; empty when not given.
usage_scoped=$(jq -r '(.weekly_scoped_shares // []) as $shares
    | (.limits // []) | to_entries[]
    | select(.value.kind == "weekly_scoped")
    | select(.value.scope.model.display_name != null)
    | .key as $i
    | [.value.scope.model.display_name, (.value.percent // 0), (.value.resets_at // ""),
       (([$shares[] | select(.limit_index == $i) | .allowance_percent_of_weekly][0]) // 0),
       (([$shares[] | select(.limit_index == $i) | .used_percent_of_weekly][0]) // "")]
    | @tsv' "$usage_cache" 2>/dev/null)

# Each per-model window: its name, use, reset, share of the week and how much
# of the week it has used.  Parallel indexed arrays, not an associative array —
# /bin/bash on macOS is 3.2.
scoped_names=(); scoped_pcts=(); scoped_resets=(); scoped_shares=(); scoped_used_week=()
if [ -n "$usage_scoped" ]; then
    now_epoch=$(date +%s)
    # Here-string, NOT a pipe: under bash 3.2 `... | while read` runs the loop
    # in a subshell and every array append below is discarded.
    while IFS=$'\t' read -r m_name m_pct m_reset m_share m_used_week; do
        [ -z "$m_name" ] && continue
        # display_name is server-controlled and ends up in the terminal — strip
        # anything that could carry an escape sequence, and bound the length.
        m_name=$(printf '%s' "$m_name" | tr -cd '[:alnum:] ._()-' | cut -c1-24)
        [ -z "$m_name" ] && continue

        m_epoch=$(iso_to_epoch "$m_reset")
        # Drop windows that already rolled over — a stale cache would otherwise
        # show a window that has reset.
        [ -n "$m_epoch" ] && [ "$m_epoch" -le "$now_epoch" ] 2>/dev/null && continue

        scoped_names+=("$m_name")
        scoped_pcts+=("$m_pct")
        scoped_resets+=("$m_epoch")
        scoped_shares+=("${m_share%.*}")
        scoped_used_week+=("$m_used_week")
    done <<< "$usage_scoped"
fi

# ---- Context: this session's context window, in tokens ----
# Exact count when Claude Code gives total_input_tokens, else derived from the
# percentage.
ctx_used=""
if [ -n "$ctx_size" ] && [ "$ctx_size" -gt 0 ] 2>/dev/null; then
    ctx_used="$ctx_in_tokens"
    if [ -z "$ctx_used" ] && [ -n "$used_pct" ]; then
        ctx_used=$(( ctx_size * $(printf "%.0f" "$used_pct") / 100 ))
    fi
fi

# The week's use from the cached usage response too: Claude Code's figure and
# the cache's can lag each other, and the bar and its per-model split must
# agree.  Within the same window (reset times within an hour), the larger one
# is the newer — use only rises until the window resets.  No stdin figure at
# all: the cache's, with its reset.
IFS=$'\x1f' read -r c7_pct c7_reset <<< "$(jq -r '[(.seven_day.utilization // ""), (.seven_day.resets_at // "")]
    | map(tostring) | join("\u001f")' "$usage_cache" 2>/dev/null)"
c7_epoch=$(iso_to_epoch "$c7_reset")
if [ -n "$c7_pct" ] && [ -n "$c7_epoch" ]; then
    if [ -z "$rl_7d_pct" ]; then
        rl_7d_pct="$c7_pct"; rl_7d_reset="$c7_epoch"
    elif [ -n "$rl_7d_reset" ]; then
        gap=$(( ${rl_7d_reset%.*} - c7_epoch )); gap=${gap#-}
        [ "$gap" -lt 3600 ] && awk -v a="$c7_pct" -v b="$rl_7d_pct" 'BEGIN { exit !(a > b) }' && rl_7d_pct="$c7_pct"
    fi
fi

# This week's spend, in total and per model (see track_cost); feeds Today and
# This week, and splits the week between models.  The week follows the weekly
# limit's window (it began at resets_at − 7 days).
week_start=""
[ -n "$rl_7d_reset" ] && week_start=$(( ${rl_7d_reset%.*} - 7 * 86400 ))
[ -n "$cost_usd" ] && [ -n "$session_id" ] && track_cost "$session_id" "$cost_usd" "$week_start" "$model_name"

# The week's share per model, by share of the week:
#   * a model with its own weekly window (Fable): Anthropic's exact share of
#     the week (used_percent_of_weekly);
#   * every other model with spend tracked this week: an ESTIMATE (marked ~),
#     the rest of the weekly percentage split by each one's tracked spend.
breakdown_rows=""
if [ -n "$rl_7d_pct" ]; then
    bd_in=""
    i=0
    while [ "$i" -lt "${#scoped_names[@]}" ]; do
        bd_in="${bd_in}E"$'\t'"${scoped_names[$i]}"$'\t'"${scoped_used_week[$i]}"$'\t'"${scoped_pcts[$i]}"$'\t'"${scoped_shares[$i]}"$'\t'"${scoped_resets[$i]}"$'\n'
        i=$(( i + 1 ))
    done
    i=0
    while [ "$i" -lt "${#COST_MODEL_NAMES[@]}" ]; do
        bd_in="${bd_in}T"$'\t'"${COST_MODEL_NAMES[$i]}"$'\t'"${COST_MODEL_DOLLARS[$i]}"$'\n'
        i=$(( i + 1 ))
    done
    # Out: sort key, kind, name, percent text, dollars, own %, share, reset epoch.
    breakdown_rows=$(printf '%s' "$bd_in" | awk -F'\t' -v OFS='\t' -v W="${rl_7d_pct:-0}" '
        function pct(p, mark) { if (p == "") return "-"; if (p > 0 && p < 1) return mark "<1%"; return mark sprintf("%d%%", p + 0.5) }
        $1 == "E" { n++; en[n] = $2; eu[n] = $3; eo[n] = $4; es[n] = $5; er[n] = $6; next }
        $1 == "T" { t++; tn[t] = $2; td[t] = $3; next }
        END {
            for (i = 1; i <= n; i++) if (eu[i] != "") exact += eu[i]
            for (j = 1; j <= t; j++) {
                owner[j] = 0
                for (i = 1; i <= n; i++) if (index(tn[j], en[i]) == 1) owner[j] = i
                if (owner[j]) ed[owner[j]] += td[j]; else rest += td[j]
            }
            left = W - exact; if (left < 0) left = 0
            for (i = 1; i <= n; i++) print (eu[i] == "" ? -1 : eu[i]), "E", en[i], pct(eu[i], ""), ed[i] + 0, eo[i], es[i], er[i]
            for (j = 1; j <= t; j++) if (!owner[j] && td[j] > 0) {
                e = (rest > 0 ? left * td[j] / rest : 0)
                print e, "T", tn[j], pct(e, "~"), td[j], "", "", ""
            }
            # Use left over with no tracked spend to split it by (spent before
            # tracking began): one grey entry, so the split adds up to the week.
            if (rest <= 0 && left >= 0.5) print left, "O", "Other models", pct(left, "~"), 0, "", "", ""
        }' | sort -t$'\t' -k1,1 -gr)
fi

# ===========================================================================
# LEFT COLUMN — limits:  Context · 5 hours · Week · the model split · each
# model's own weekly window (Fable).  Labels share one width.
# ===========================================================================
LEFT=()
lbl_w=7
for l in "Context" "Week" "${scoped_names[@]}"; do [ "${#l}" -gt "$lbl_w" ] && lbl_w=${#l}; done
lbl_w=$(( lbl_w + 2 ))

if [ -n "$ctx_used" ]; then
    cell=$(meter_cell "Context" "$used_pct" "${C_CYAN}$(format_token_count "$ctx_used") / $(format_token_count "$ctx_size")${C_RESET}" "$lbl_w")
else
    cell=$(meter_cell "Context" "$used_pct" "" "$lbl_w")
fi
[ -n "$cell" ] && LEFT+=("$cell")

reset_text=$(format_reset_time "$rl_5h_reset")
cell=$(meter_cell "5 hours" "$rl_5h_pct" "${reset_text:+${C_DIM}${reset_text}${C_RESET}}" "$lbl_w")
[ -n "$cell" ] && LEFT+=("$cell")

reset_text=$(format_reset_time "$rl_7d_reset")
cell=$(meter_cell "Week" "$rl_7d_pct" "${reset_text:+${C_DIM}${reset_text}${C_RESET}}" "$lbl_w")
[ -n "$cell" ] && LEFT+=("$cell")

# The model split, one line: "8% Fable · ~1% Opus 5.5", each in its colour.
if [ -n "$breakdown_rows" ]; then
    split=""
    while IFS=$'\t' read -r _k _kind bd_name bd_pct _rest; do
        [ -z "$bd_name" ] && continue
        [ "$bd_pct" = "-" ] && bd_pct="" || bd_pct="$bd_pct "
        [ -n "$split" ] && split="${split}${C_DIM} · ${C_RESET}"
        split="${split}$(model_color "$bd_name")${bd_pct}${bd_name}${C_RESET}"
    done <<< "$breakdown_rows"
    [ -n "$split" ] && LEFT+=("  ${split}")
fi

# Each model's own weekly window keeps its dedicated bar: its use of its own
# limit, and the share of the week it may take.
i=0
while [ "$i" -lt "${#scoped_names[@]}" ]; do
    sc_detail=""
    if [ -n "${scoped_shares[$i]}" ] && [ "${scoped_shares[$i]}" -gt 0 ] 2>/dev/null; then
        sc_detail="${C_DIM}of ${scoped_shares[$i]}% week${C_RESET}"
    fi
    cell=$(meter_cell "${scoped_names[$i]}" "${scoped_pcts[$i]}" "$sc_detail" "$lbl_w")
    [ -n "$cell" ] && LEFT+=("$cell")
    i=$(( i + 1 ))
done

# ===========================================================================
# RIGHT COLUMN — money:  Session · Today · This week · Cache.
# The money rows' details start at one column.
# ===========================================================================
RIGHT=()
r_lbl_w=11
money_w=0
for m in "$cost_usd" "$COST_TODAY" "$COST_WEEK"; do
    [ -z "$m" ] && continue
    m=$(printf '$%.2f' "$m"); [ "${#m}" -gt "$money_w" ] && money_w=${#m}
done
money_w=$(( money_w + 3 ))

# A right-column row: label, then a money figure padded to the money width
# when a detail follows it.
money_row() {
    local label="$1" dollars="$2" detail="$3" text
    text=$(printf '$%.2f' "$dollars")
    if [ -n "$detail" ]; then
        printf '%s%-*s%s%s%-*s%s%s' "$C_LABEL" "$r_lbl_w" "$label" "$C_RESET" "$C_YELLOW" "$money_w" "$text" "$C_RESET" "$detail"
    else
        printf '%s%-*s%s%s%s%s' "$C_LABEL" "$r_lbl_w" "$label" "$C_RESET" "$C_YELLOW" "$text" "$C_RESET"
    fi
}

# Session: this session's cost at API prices, how long it has been open, lines.
if [ -n "$cost_usd" ]; then
    s_detail=""
    [ -n "$cost_wall_ms" ] && s_detail="${C_DIM}open $(fmt_duration_ms "$cost_wall_ms")${C_RESET}"
    if [ -n "$lines_added" ] || [ -n "$lines_removed" ]; then
        [ -n "$s_detail" ] && s_detail="${s_detail}${C_DIM} · ${C_RESET}"
        s_detail="${s_detail}${C_GREEN}+$(commas "${lines_added:-0}")${C_RESET}${C_DIM} / ${C_RESET}${C_RED}−$(commas "${lines_removed:-0}")${C_RESET}"
    fi
    RIGHT+=("$(money_row "Session" "$cost_usd" "$s_detail")")
fi

# Today / This week: every session's spend (see track_cost).  The week follows
# the weekly limit's window; while counting began within it, since when.
if [ -n "$cost_usd" ] && [ -n "$session_id" ] && [ -n "$COST_TODAY" ]; then
    RIGHT+=("$(money_row "Today" "$COST_TODAY" "")")
    w_detail=""
    if [ -n "$COST_BEGIN" ] && [ "$COST_BEGIN" -gt "${week_start:-$(( $(date +%s) - 7 * 86400 ))}" ] 2>/dev/null; then
        w_detail="${C_DIM}since $(date -r "$COST_BEGIN" "+%b %-d %-I:%M%p" 2>/dev/null | sed 's/AM$/am/; s/PM$/pm/')${C_RESET}"
    fi
    RIGHT+=("$(money_row "This week" "$COST_WEEK" "$w_detail")")
fi

# Cache: hit rate over the session's requests, and when it goes cold — after
# that, the next send writes the whole context again.
if [ -n "$pc_requests" ] && [ "$pc_requests" -gt 0 ] 2>/dev/null; then
    pc_ratio=$(( (pc_requests - ${pc_misses:-0}) * 100 / pc_requests ))
    if [ "$pc_ratio" -ge 90 ]; then pc_color="$C_GREEN"; elif [ "$pc_ratio" -ge 70 ]; then pc_color="$C_YELLOW"; else pc_color="$C_RED"; fi
    pc_text="${pc_color}${pc_ratio}% hit${C_RESET}"
    if [ "$pc_warm" = "true" ] && [ -n "$pc_expires" ]; then
        pc_text="${pc_text}${C_DIM} · warm until $(clock_time "$pc_expires")${C_RESET}"
    elif [ "$pc_warm" = "false" ]; then
        pc_text="${pc_text}${C_YELLOW} · cold · next send re-reads $(format_token_count "${pc_recache:-${ctx_in_tokens:-0}}")${C_RESET}"
    fi
    RIGHT+=("$(printf '%s%-*s%s' "$C_LABEL" "$r_lbl_w" "Cache" "$C_RESET")${pc_text}")
fi

print_columns

# Always exit clean — prior [ -n ... ] tests leak their non-zero exit when the
# conditional is false, and this script runs on every redraw.
exit 0