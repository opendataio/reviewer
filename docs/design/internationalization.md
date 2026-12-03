# Internationalization

Keep English and Simplified Chinese messages in `public/locale-en.js` and `public/locale-zh.js`. Use the same stable keys and substitution fields in both files. Route workspace and cloud UI text through their existing localization entry points. Return stable error keys for new API messages shown in the UI. Localize labels, accessible names, status, empty states, and validation feedback.

Keep repository names, commit messages, log excerpts and other external data verbatim and escape them when rendering. Format dates using the configured time zone and the active locale. Verify both languages on the normal page, including empty and failure states and switching without losing the current form state. Automated review replies use the applicable repository communication policy.
