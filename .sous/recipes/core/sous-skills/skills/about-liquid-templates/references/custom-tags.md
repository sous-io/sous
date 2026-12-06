# Custom Tags in Detail

The file tags and the settings-module tag, with their attributes and examples.

**`getFiles`**: globs files under a root directory and assigns the resulting array to a
template variable. It renders nothing; present the results yourself with a `for` loop.
Each entry has `path`, `dir`, `relPath`, and `name`. `include`/`exclude` take
comma-separated glob patterns matched relative to `root`, and attribute values may be
quoted strings or scope variables. The optional `import="<exportName>"` dynamically
imports each file and attaches that export to the entry (files that fail to import, or
that lack the export, are dropped); this is how a manifest of scripts reads its own
metadata:

```
{% getFiles tasks root=scriptsDir include="*.mjs" import="meta" %}
{% for t in tasks %}
### {{ t.meta.name }}
- Script: `{{ t.path }}`
{% endfor %}
```

**`listFiles`**: the convenience counterpart to `getFiles`: it globs and renders a
markdown bullet list of file names inline, with no loop needed. Add `relative="true"` to
render paths relative to the root instead of bare file names:

```
{% listFiles root=scriptsDir include="*.mjs" %}
```

**`exportScalarVarsJs`**: emits every in-scope scalar variable (string, finite number,
boolean) as an ES module default export, keys sorted. Objects, arrays, `null` and
non-finite numbers are skipped, and so is every secret (the same ones `showVars` hides),
since runtime code would read a mask as a real value. Use it to compile a settings module that runtime code
imports, rather than re-deriving project configuration:

```
{% exportScalarVarsJs %}
```
{% endraw %}
