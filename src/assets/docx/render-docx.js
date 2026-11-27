// Runs inside the headless browser that turns a Word file into a PDF, never
// in Node (see src/lib/services/docx-to-pdf.ts). It is loaded as it is, as
// a script, after JSZip and docx-preview, and defines one function:
// window.__renderDocx(base64), which draws the document into #out, one
// <section class="docx"> per page, and gets it ready to print.
//
// Plain JavaScript on purpose: a compiled function handed to the browser
// can depend on helpers the browser does not have.

(function () {
  "use strict";

  var W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  // Stand-ins for page numbers, filled in once the pages are known. Made of
  // invisible characters, so one can never be mistaken for real text.
  var PAGE_TOKEN = "\u2063\u2060PAGE\u2060\u2063";
  var PAGES_TOKEN = "\u2063\u2060NUMPAGES\u2060\u2063";

  // Word's own fonts are not free to ship. These free fonts are drawn to
  // the same widths, so lines and pages break where they do in Word.
  var FONT_ALIASES = {
    aptos: "Carlito",
    "aptos display": "Carlito",
    arial: "Arimo",
    arimo: "Arimo",
    "book antiqua": "Tinos",
    calibri: "Carlito",
    "calibri light": "Carlito",
    caladea: "Caladea",
    cambria: "Caladea",
    "cambria math": "Caladea",
    carlito: "Carlito",
    "century gothic": "Arimo",
    consolas: "Cousine",
    courier: "Cousine",
    "courier new": "Cousine",
    cousine: "Cousine",
    garamond: "Tinos",
    georgia: "Tinos",
    helvetica: "Arimo",
    "helvetica neue": "Arimo",
    "liberation mono": "Cousine",
    "liberation sans": "Arimo",
    "liberation serif": "Tinos",
    "segoe ui": "Arimo",
    tahoma: "Arimo",
    times: "Tinos",
    "times new roman": "Tinos",
    tinos: "Tinos",
    "trebuchet ms": "Arimo",
    verdana: "Arimo",
  };
  var GENERIC_FAMILIES = {
    cursive: true,
    fantasy: true,
    monospace: true,
    "sans-serif": true,
    serif: true,
  };
  // What any character the document's fonts do not have is drawn with.
  var FALLBACK_FAMILIES = ["Carlito", "Noto Sans"];

  function attr(element, name) {
    return (
      element.getAttributeNS(W, name) || element.getAttribute("w:" + name) || ""
    );
  }

  function tokenFor(instruction) {
    var match = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i.exec(instruction || "");

    if (!match) {
      return null;
    }

    return match[1].toUpperCase() === "PAGE" ? PAGE_TOKEN : PAGES_TOKEN;
  }

  function tokenRun(doc, token, styleFrom) {
    var run = doc.createElementNS(W, "w:r");
    var properties = styleFrom
      ? styleFrom.getElementsByTagNameNS(W, "rPr")[0]
      : null;
    var text = doc.createElementNS(W, "w:t");

    if (properties) {
      run.appendChild(properties.cloneNode(true));
    }

    text.textContent = token;
    run.appendChild(text);

    return run;
  }

  // The renderer draws no fields. A page number field would show the number
  // Word saved with it, often "1" on every page, or nothing at all. Page
  // numbers become stand-ins to fill in later; any other field keeps the
  // result Word saved with it.
  function rewriteFields(doc) {
    var simple = Array.prototype.slice.call(
      doc.getElementsByTagNameNS(W, "fldSimple"),
    );

    simple.forEach(function (field) {
      var parent = field.parentNode;
      var token = tokenFor(attr(field, "instr"));

      if (!parent) {
        return;
      }

      if (token) {
        parent.replaceChild(
          tokenRun(doc, token, field.getElementsByTagNameNS(W, "r")[0]),
          field,
        );
        return;
      }

      while (field.firstChild) {
        parent.insertBefore(field.firstChild, field);
      }

      parent.removeChild(field);
    });

    var runs = Array.prototype.slice.call(doc.getElementsByTagNameNS(W, "r"));
    var open = [];

    runs.forEach(function (run) {
      var marks = run.getElementsByTagNameNS(W, "fldChar");

      if (marks.length > 0) {
        var type = attr(marks[0], "fldCharType");

        if (type === "begin") {
          open.push({
            begin: run,
            instruction: "",
            results: [],
            stage: "instruction",
          });
        } else if (type === "separate" && open.length > 0) {
          open[open.length - 1].stage = "result";
        } else if (type === "end" && open.length > 0) {
          var field = open.pop();
          var token = open.length === 0 ? tokenFor(field.instruction) : null;

          if (token) {
            var texts = [];

            field.results.forEach(function (resultRun) {
              texts = texts.concat(
                Array.prototype.slice.call(
                  resultRun.getElementsByTagNameNS(W, "t"),
                ),
              );
            });

            if (texts.length > 0) {
              texts[0].textContent = token;
              texts.slice(1).forEach(function (text) {
                text.textContent = "";
              });
            } else if (run.parentNode) {
              run.parentNode.insertBefore(
                tokenRun(doc, token, field.begin),
                run.nextSibling,
              );
            }
          }
        }

        return;
      }

      var current = open[open.length - 1];

      if (!current) {
        return;
      }

      if (current.stage === "instruction") {
        Array.prototype.forEach.call(
          run.getElementsByTagNameNS(W, "instrText"),
          function (instruction) {
            current.instruction += instruction.textContent;
          },
        );
      } else if (open.length === 1) {
        current.results.push(run);
      }
    });
  }

  // A section break normally starts a new page, but the renderer only starts
  // one at a page break, so one is added where each such section ends.
  // Continuous breaks stay on the page, as in Word.
  function breakAtSections(doc) {
    var paragraphs = Array.prototype.slice.call(
      doc.getElementsByTagNameNS(W, "p"),
    );

    paragraphs.forEach(function (paragraph) {
      var properties = null;

      Array.prototype.forEach.call(paragraph.childNodes, function (child) {
        if (child.namespaceURI === W && child.localName === "pPr") {
          properties = child;
        }
      });

      if (!properties) {
        return;
      }

      var section = null;

      Array.prototype.forEach.call(properties.childNodes, function (child) {
        if (child.namespaceURI === W && child.localName === "sectPr") {
          section = child;
        }
      });

      if (!section) {
        return;
      }

      var type = section.getElementsByTagNameNS(W, "type")[0];

      if (type && attr(type, "val") === "continuous") {
        return;
      }

      var run = doc.createElementNS(W, "w:r");
      var pageBreak = doc.createElementNS(W, "w:br");

      pageBreak.setAttributeNS(W, "w:type", "page");
      run.appendChild(pageBreak);
      paragraph.appendChild(run);
    });
  }

  function hasContent(element) {
    return (
      element.textContent.replace(/[\s\u200b\u2060\u2063\u00a0]/g, "") !== "" ||
      element.querySelector("img, svg, table, canvas, object") !== null
    );
  }

  function childByTag(element, tagName) {
    for (var index = 0; index < element.children.length; index += 1) {
      if (element.children[index].tagName === tagName) {
        return element.children[index];
      }
    }

    return null;
  }

  function pageHeightPx(section) {
    var probe = document.createElement("div");

    probe.style.height =
      section.style.minHeight || section.style.height || "792pt";
    document.body.appendChild(probe);

    var height = probe.getBoundingClientRect().height;

    document.body.removeChild(probe);

    return height;
  }

  // Pages break where Word last saved them. A file from somewhere else
  // (Google Docs, LibreOffice) does not say, and its sections arrive as one
  // tall page each. Those are cut between paragraphs and tables, with the
  // header and footer repeated, so page numbers come out right.
  function paginate(section) {
    var pages = [section];
    var current = section;

    for (var guard = 0; guard < 1000; guard += 1) {
      var limit = pageHeightPx(current);
      var box = current.getBoundingClientRect();

      if (box.height <= limit + 1) {
        break;
      }

      var body = childByTag(current, "ARTICLE");
      var footer = childByTag(current, "FOOTER");

      if (!body || body.children.length < 2) {
        break;
      }

      var reserved = footer
        ? box.bottom - footer.getBoundingClientRect().top
        : parseFloat(getComputedStyle(current).paddingBottom) || 0;
      var bottom = box.top + limit - reserved;
      var cut = -1;

      for (var index = 1; index < body.children.length; index += 1) {
        if (body.children[index].getBoundingClientRect().bottom > bottom) {
          cut = index;
          break;
        }
      }

      if (cut < 0) {
        break;
      }

      var next = current.cloneNode(false);
      var nextBody = body.cloneNode(false);
      var header = childByTag(current, "HEADER");

      if (header) {
        next.appendChild(header.cloneNode(true));
      }

      next.appendChild(nextBody);

      if (footer) {
        next.appendChild(footer.cloneNode(true));
      }

      while (body.children.length > cut) {
        nextBody.appendChild(body.children[cut]);
      }

      current.parentNode.insertBefore(next, current.nextSibling);
      pages.push(next);
      current = next;
    }

    return pages;
  }

  function quoteFamily(name) {
    return GENERIC_FAMILIES[name.toLowerCase()]
      ? name.toLowerCase()
      : '"' + name.replace(/["\\]/g, "") + '"';
  }

  function mapFamilies(value) {
    var seen = {};
    var names = value
      .split(",")
      .map(function (name) {
        return name
          .trim()
          .replace(/^["']|["']$/g, "")
          .trim();
      })
      .filter(Boolean)
      .map(function (name) {
        return FONT_ALIASES[name.toLowerCase()] || name;
      });

    // A variable is resolved by the browser: keep it as it is.
    if (
      names.some(function (name) {
        return /^var\(/i.test(name);
      })
    ) {
      return value;
    }

    return names
      .concat(FALLBACK_FAMILIES)
      .filter(function (name) {
        var key = name.toLowerCase();

        if (seen[key]) {
          return false;
        }

        seen[key] = true;
        return true;
      })
      .map(quoteFamily)
      .join(", ");
  }

  function mapFontsInCss(css) {
    return css
      .replace(/(font-family\s*:\s*)([^;}]+)/gi, function (_, start, value) {
        return start + mapFamilies(value);
      })
      .replace(
        /(--docx-[\w-]*font\s*:\s*)([^;}]+)/gi,
        function (_, start, value) {
          return start + mapFamilies(value);
        },
      );
  }

  function replaceTokens(root, page, pages) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var node = walker.nextNode();

    while (node) {
      if (node.nodeValue.indexOf("\u2063") !== -1) {
        node.nodeValue = node.nodeValue
          .split(PAGE_TOKEN)
          .join(String(page))
          .split(PAGES_TOKEN)
          .join(String(pages));
      }

      node = walker.nextNode();
    }
  }

  function toBytes(base64) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);

    for (var index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return bytes;
  }

  window.__renderDocx = async function (base64) {
    var zip = await window.JSZip.loadAsync(toBytes(base64));
    var parts = Object.keys(zip.files).filter(function (name) {
      return /^word\/(document|header\d*|footer\d*)\.xml$/i.test(name);
    });

    for (var index = 0; index < parts.length; index += 1) {
      var xml = await zip.file(parts[index]).async("string");
      var doc = new DOMParser().parseFromString(xml, "application/xml");

      if (doc.getElementsByTagName("parsererror").length === 0) {
        rewriteFields(doc);

        if (/document\.xml$/i.test(parts[index])) {
          breakAtSections(doc);
        }

        zip.file(parts[index], new XMLSerializer().serializeToString(doc));
      }
    }

    var out = document.getElementById("out");

    await window.docx.renderAsync(
      await zip.generateAsync({ type: "uint8array" }),
      out,
      null,
      {
        breakPages: true,
        experimental: true,
        ignoreLastRenderedPageBreak: false,
        inWrapper: true,
        // HTML embedded in a Word file is not drawn: it would be a page of
        // its own, with its own scripts.
        renderAltChunks: false,
        renderComments: false,
        renderFooters: true,
        renderHeaders: true,
        useBase64URL: true,
      },
    );

    Array.prototype.forEach.call(
      out.querySelectorAll("style"),
      function (style) {
        style.textContent = mapFontsInCss(style.textContent);
      },
    );
    Array.prototype.forEach.call(
      out.querySelectorAll("[style]"),
      function (element) {
        element.setAttribute(
          "style",
          mapFontsInCss(element.getAttribute("style")),
        );
      },
    );

    await document.fonts.ready;

    var rendered = Array.prototype.slice.call(
      out.querySelectorAll("section.docx"),
    );

    // An added page break can leave a page with nothing on it.
    rendered.forEach(function (section) {
      var body = childByTag(section, "ARTICLE");

      if (rendered.length > 1 && body && !hasContent(body)) {
        section.parentNode.removeChild(section);
      }
    });

    var sections = [];

    Array.prototype.slice
      .call(out.querySelectorAll("section.docx"))
      .forEach(function (section) {
        sections = sections.concat(paginate(section));
      });

    var pageRules = [];
    var overflow = false;

    sections.forEach(function (section, index) {
      var width = section.style.width || "612pt";
      var height = section.style.minHeight || section.style.height || "792pt";

      replaceTokens(section, index + 1, sections.length);
      // Each page prints at its own size, so a landscape page stays one.
      pageRules.push(
        "@page p" +
          index +
          " { size: " +
          width +
          " " +
          height +
          "; margin: 0; }",
      );
      section.style.setProperty("page", "p" + index);

      // Still taller than its page: a table or picture bigger than a page.
      if (section.getBoundingClientRect().height > pageHeightPx(section) + 1) {
        overflow = true;
      }
    });

    var pageStyle = document.createElement("style");

    pageStyle.textContent = pageRules.join("\n");
    document.head.appendChild(pageStyle);
    await document.fonts.ready;

    return { overflow: overflow, pages: sections.length };
  };
})();
