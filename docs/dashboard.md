# Personal Dashboard Widget

Show the current Mac track and a sampled lyric line. This is not the
live karaoke viewport: Even's shortest widget refresh is 60 seconds.
Open Lyrics Glow itself for line-by-line playback, iPhone Spotify OAuth,
or manually selected songs. Widget data never inherits plugin settings.

1. Start `npm run widget:serve` on the host that runs phils-bridge on port
   8790. Set `WIDGET_UPSTREAM_URL` to use a different trusted now-playing feed.
2. Provide a private, phone-trusted HTTPS listener routing only `/status`
   to `http://127.0.0.1:8792/status`, for example a private tailnet listener
   restricted to your devices. Do not expose phils-bridge or its other routes.
3. Run `LYRICS_WIDGET_URL=https://<private-host>/status npm run widget:pack`.
   Install `lyrics-glow-personal.ehpk` as a private build and add the widget
   in Dashboard. Reserve that version for one variant on the Hub.

The endpoint is fixed at packaging; moving it requires a new build. The widget
feed sends artist, track and (if known) duration to LRCLIB to fetch timed lyrics.
It does not send OAuth credentials or full playback history. The lens shows
when the snapshot was taken; Even may retain it if the phone cannot refresh.
A multi-user public relay would need separate authenticated accounts and
explicitly approved data sharing; none is deployed by this repo.

On G2: verify Card and Expanded, long text clipping, new track, pause,
missing timed lyrics, refresh after reconnect and visibly stale/offline data.
The simulator covers the interactive plugin only.
