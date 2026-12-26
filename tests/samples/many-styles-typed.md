Project plan with a **bold** start, _under italics_, *star italics*, __strong__ and ***both***.
Second line of the same paragraph, wrapped by hand.
Third line ends with two spaces  
and goes on.

Setext heading
==============

## Heading with `code` and **bold** ##

##### Level five

###### Level six

* Star bullet
* Another with **bold**: and text
  * Nested by two
    * Nested by four
+ Plus bullet

1) First
2) Second
   continued line
3) Third

1. One
1. Also one
1. Again one

- [ ] Open task
- [x] Done task
- [/] Half done
- [-] Cancelled

- Loose item

- Loose second

  With a paragraph

Name | Role | Cost
:--- | :---: | ---:
Ana | Lead **dev** | $5
Bo | [[Bo Li\|Bo]] | $10 and $20

| a | b |
|---|---|
| x<br>y | `p|q` |

***

> Quote line one
> line two
>
> - in quote

> [!NOTE]
> Upper case type

> [!warning]- Folded *title*
> Body with #tag

> [!my-custom] Custom
> Text

Links: [[Roadmap]], [[Roadmap|the map]], ![[Roadmap#Part]], <https://example.com>, https://example.com/a_b_c, [x](https://example.com/a(b)), [note](Other%20note.md).

Footnote here[^1] and inline ^[inline note]. ==High== ~~gone~~ $a_1 < b$ and a < b > c & d. #tag/sub 2*3*4 snake_case_name \*escaped\* "quotes" -- dash...

[^1]: The footnote text.

```dataview
TABLE file.mtime
```

```js {1,2} title="x"
const a = 1;
```

    indented code

$$
\int_0^1 x
$$

Term with trailing block id ^abc123

<u>under</u> <kbd>Ctrl</kbd> <sub>2</sub> H<sup>2</sup> <mark>m</mark>

%% hidden %%

Emoji 🎉 and :smile: and [ ] brackets [not a link] {curly} | pipe

- item with `code`
	- tab child
		1. numbered child
		2. second
