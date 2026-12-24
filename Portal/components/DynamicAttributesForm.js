// Portal/components/DynamicAttributesForm.js
// Formulário dinâmico de atributos de categoria do Mercado Livre.
// Uso: DynamicAttributesForm.mount(container, { atributos, valoresIniciais, onChange })
(function (global) {
  "use strict";

  function escapeHtml(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Medidas da embalagem do vendedor: a categoria as traz "hidden" e sem
  // required, mas o ML recusa o anúncio sem elas. Ficam visíveis e obrigatórias
  // (fora do formulário o salvamento automático as apagaria do rascunho).
  const EMBALAGEM = ["SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT"];

  function isEmbalagem(attr) {
    return !!(attr && EMBALAGEM.indexOf(String(attr.id)) >= 0 && !(attr.tags && attr.tags.read_only));
  }

  function isRequired(attr) {
    return !!(attr && (attr.required || isEmbalagem(attr) || (attr.tags && (attr.tags.required || attr.tags.catalog_required))));
  }

  function normNome(v) {
    return String(v == null ? "" : v).trim().toLowerCase();
  }

  function copiarValores(values) {
    return (Array.isArray(values) ? values : []).map(function (v) {
      if (!v || typeof v !== "object") return v;
      var o = {};
      if (v.id != null) o.id = v.id;
      if (v.name != null) o.name = v.name;
      return o;
    });
  }

  function temValorInicial(v) {
    if (!v) return false;
    if (Array.isArray(v.values) && v.values.length) return true;
    if (v.value_id != null && String(v.value_id).trim() !== "") return true;
    if (v.value_name != null && String(v.value_name).trim() !== "") return true;
    if (v.number != null && String(v.number).trim() !== "") return true;
    return false;
  }

  function ehMultivalor(valor) {
    return !!(valor && Array.isArray(valor.values) && valor.values.length);
  }

  function idExisteNaCategoria(id, values) {
    return (Array.isArray(values) ? values : []).some(function (v) {
      return v && v.id != null && String(v.id) === String(id);
    });
  }

  function multivalorValido(multiValues, valuesCategoria) {
    return (Array.isArray(multiValues) ? multiValues : []).every(function (v) {
      if (!v || typeof v !== "object") return true;
      if (v.id == null || String(v.id).trim() === "") return true;
      return idExisteNaCategoria(v.id, valuesCategoria);
    });
  }

  function valoresMultivalorParaCategoria(multiValues, valuesCategoria) {
    const lista = copiarValores(multiValues);
    if (!Array.isArray(valuesCategoria) || !valuesCategoria.length) return lista;
    return lista.map(function (v) {
      if (!v || typeof v !== "object") return v;
      if (v.id == null || String(v.id).trim() === "") return v;
      if (idExisteNaCategoria(v.id, valuesCategoria)) return v;
      var soNome = {};
      if (v.name != null) soNome.name = v.name;
      return soNome;
    });
  }

  // Valor sugerido pelo ML com o mesmo id ou, na falta dele, o mesmo nome.
  function acharValor(values, current) {
    const vid = String((current && current.value_id) || "");
    const nome = normNome(current && current.value_name);
    return (
      values.find(function (v) { return vid && String(v.id) === vid; }) ||
      values.find(function (v) { return nome && normNome(v.name) === nome; }) ||
      null
    );
  }

  function renderField(attr, valor) {
    const required = isRequired(attr);
    const values = Array.isArray(attr.values) ? attr.values : [];
    const id = "cam-attr-" + escapeHtml(attr.id);
    const label =
      escapeHtml(attr.name || attr.id) +
      (required ? ' <span class="vf-field__required">*</span>' : "");

    let control = "";
    const current = valor || {};
    const multi = ehMultivalor(current);

    // Select fechado só para "list" e "boolean". Nos demais tipos (ex.: Marca,
    // value_type "string") os valores do ML são só sugestões e o seller pode
    // ter outro: vira texto livre com as sugestões num datalist.
    if (values.length > 0 && (attr.value_type === "list" || attr.value_type === "boolean")) {
      const escolhido = multi ? null : acharValor(values, current);
      const multiOk = multi && multivalorValido(current.values, values);
      // Valor salvo que não está entre as opções (ex.: veio de um clone ou
      // multivalor vindo da ficha do seller): fica como opção extra para não
      // sumir no primeiro salvamento automático. Multivalor só se todos os
      // ids existirem na categoria atual; senão o campo volta a "Selecione...".
      const extra = [];
      if (multiOk) {
        const rotuloMulti = current.value_name != null && String(current.value_name).trim() !== ""
          ? String(current.value_name)
          : copiarValores(current.values).map(function (v) { return v && v.name != null ? v.name : ""; }).filter(Boolean).join(", ");
        extra.push(
          '<option value="' + escapeHtml(rotuloMulti) + '" data-multi="1" selected>' +
          escapeHtml(rotuloMulti) + "</option>"
        );
      } else if (!multi && !escolhido && current.value_id) {
        extra.push(
          '<option value="' + escapeHtml(current.value_id) + '" selected>' +
          escapeHtml(current.value_name || current.value_id) + "</option>"
        );
      }
      const opts = ['<option value="">Selecione...</option>']
        .concat(extra)
        .concat(
          values.map(function (v) {
            const selected = escolhido && String(escolhido.id) === String(v.id) ? " selected" : "";
            return (
              '<option value="' +
              escapeHtml(v.id) +
              '"' +
              selected +
              ">" +
              escapeHtml(v.name) +
              "</option>"
            );
          })
        )
        .join("");
      control =
        '<select class="vf-select cam-attr-input" data-attr-id="' +
        escapeHtml(attr.id) +
        '" data-mode="list" id="' +
        id +
        '"' +
        (required ? " required" : "") +
        ">" +
        opts +
        "</select>";
    } else if (attr.value_type === "number_unit" && Array.isArray(attr.allowed_units) && attr.allowed_units.length) {
      const unit = current.unit || attr.default_unit || (attr.allowed_units[0] && attr.allowed_units[0].id) || "";
      const unidades = attr.allowed_units.map(function (u) {
        return { id: u.id || u, nome: u.name || u.id || u };
      });
      let unitOpts = "";
      if (unit && !unidades.some(function (u) { return String(u.id) === String(unit); })) {
        unitOpts += '<option value="' + escapeHtml(unit) + '" selected>' + escapeHtml(unit) + "</option>";
      }
      unitOpts += attr.allowed_units
        .map(function (u) {
          const uid = u.id || u;
          const uname = u.name || u.id || u;
          const selected = String(unit) === String(uid) ? " selected" : "";
          return (
            '<option value="' +
            escapeHtml(uid) +
            '"' +
            selected +
            ">" +
            escapeHtml(uname) +
            "</option>"
          );
        })
        .join("");
      control =
        '<div class="cam-attr-unit-row">' +
        '<input type="number" class="vf-input cam-attr-input" data-attr-id="' +
        escapeHtml(attr.id) +
        '" data-mode="number_unit" id="' +
        id +
        '" value="' +
        escapeHtml(current.number != null ? current.number : "") +
        '"' +
        (required ? " required" : "") +
        " />" +
        '<select class="vf-select cam-attr-unit" data-attr-id="' +
        escapeHtml(attr.id) +
        '">' +
        unitOpts +
        "</select>" +
        "</div>";
    } else {
      const sugestao = values.length ? acharValor(values, current) : null;
      const listId = id + "-sugestoes";
      control =
        '<input type="text" class="vf-input cam-attr-input" data-attr-id="' +
        escapeHtml(attr.id) +
        '" data-mode="string" id="' +
        id +
        '" value="' +
        escapeHtml(current.value_name || (sugestao && sugestao.name) || "") +
        '" placeholder="' +
        escapeHtml(attr.name || "") +
        '"' +
        (values.length ? ' list="' + listId + '" autocomplete="off"' : "") +
        (required ? " required" : "") +
        (attr.value_max_length ? ' maxlength="' + attr.value_max_length + '"' : "") +
        " />" +
        (values.length
          ? '<datalist id="' + listId + '">' +
            values.map(function (v) { return '<option value="' + escapeHtml(v.name) + '"></option>'; }).join("") +
            "</datalist>"
          : "");
    }

    return (
      '<div class="vf-field cam-attr-field" data-attr-id="' +
      escapeHtml(attr.id) +
      '">' +
      '<label class="vf-field__label" for="' +
      id +
      '">' +
      label +
      "</label>" +
      control +
      (attr.id
        ? '<div class="vf-field__hint vf-mono cam-attr-hint">ID: ' + escapeHtml(attr.id) + "</div>"
        : "") +
      "</div>"
    );
  }

  function collect(container) {
    if (!container) return [];
    const attrsMeta = container._camAtributos || [];
    const iniciais = container._camIniciais || {};
    const byId = {};
    attrsMeta.forEach(function (a) {
      byId[a.id] = a;
    });

    const result = [];
    const inputs = container.querySelectorAll(".cam-attr-input");
    inputs.forEach(function (input) {
      const attrId = input.getAttribute("data-attr-id");
      const mode = input.getAttribute("data-mode");
      const meta = byId[attrId] || { id: attrId, name: attrId };
      const inicial = iniciais[attrId];
      if (!attrId) return;

      if (mode === "list") {
        const valueId = String(input.value || "").trim();
        if (!valueId) return;
        const opt = input.options[input.selectedIndex];
        if (opt && opt.getAttribute("data-multi") === "1" && ehMultivalor(inicial)) {
          result.push({
            id: attrId,
            value_name: inicial.value_name != null ? inicial.value_name : (opt.textContent || valueId),
            values: valoresMultivalorParaCategoria(inicial.values, meta.values),
          });
          return;
        }
        result.push({
          id: attrId,
          value_id: valueId,
          value_name: opt ? opt.textContent : undefined,
        });
        return;
      }

      if (mode === "number_unit") {
        const num = String(input.value || "").trim();
        if (!num) return;
        const unitSel = container.querySelector(
          '.cam-attr-unit[data-attr-id="' + attrId + '"]'
        );
        const unit = unitSel ? unitSel.value : meta.default_unit || "";
        if (
          inicial &&
          String(inicial.number != null ? inicial.number : "").trim() === num &&
          String(inicial.unit || "") === unit
        ) {
          const out = { id: attrId };
          out.value_name = inicial.value_name != null ? inicial.value_name : (unit ? num + " " + unit : num);
          if (inicial.value_struct) {
            out.value_struct = { number: inicial.value_struct.number, unit: inicial.value_struct.unit };
          }
          result.push(out);
          return;
        }
        const numero = Number(num.replace(",", "."));
        const out = { id: attrId, value_name: unit ? num + " " + unit : num };
        if (unit) out.value_struct = { number: Number.isFinite(numero) ? numero : num, unit: unit };
        result.push(out);
        return;
      }

      const name = String(input.value || "").trim();
      if (!name) return;
      if (ehMultivalor(inicial)) {
        const textoInicial = String(inicial.value_name == null ? "" : inicial.value_name).trim();
        if (name === textoInicial) {
          result.push({
            id: attrId,
            value_name: inicial.value_name,
            values: valoresMultivalorParaCategoria(inicial.values, meta.values),
          });
          return;
        }
      }
      // Texto igual a uma sugestão do ML vai com o value_id dela.
      const sugerido = Array.isArray(meta.values) ? acharValor(meta.values, { value_name: name }) : null;
      result.push(sugerido ? { id: attrId, value_id: String(sugerido.id), value_name: sugerido.name } : { id: attrId, value_name: name });
    });

    return result;
  }

  function getRequiredIds(container) {
    const attrs = (container && container._camAtributos) || [];
    return attrs.filter(isRequired).map(function (a) {
      return a.id;
    });
  }

  function mount(container, options) {
    if (!container) return null;
    const opts = options || {};
    let atributos = Array.isArray(opts.atributos) ? opts.atributos : [];
    const excluirIds = Array.isArray(opts.excluirIds) ? opts.excluirIds.map(String) : [];
    const somenteIds = Array.isArray(opts.somenteIds) ? opts.somenteIds.map(String) : [];
    if (excluirIds.length) {
      atributos = atributos.filter(function (a) {
        return !a || excluirIds.indexOf(String(a.id)) < 0;
      });
    }
    if (somenteIds.length) {
      atributos = atributos.filter(function (a) {
        return a && somenteIds.indexOf(String(a.id)) >= 0;
      });
    }
    const somenteModo = somenteIds.length > 0;
    const iniciais = opts.valoresIniciais || {};
    container._camAtributos = atributos;
    container._camIniciais = iniciais;

    if (!atributos.length) {
      container.innerHTML =
        '<div class="vf-empty cam-empty"><p class="vf-empty__description">Selecione uma categoria para carregar os atributos.</p></div>';
      return { collect: function () { return []; }, getRequiredIds: function () { return []; } };
    }

    let html = "";
    if (somenteModo) {
      html += '<div class="cam-attr-grid">';
      atributos.forEach(function (a) {
        html += renderField(a, iniciais[a.id]);
      });
      html += "</div>";
    } else {
      const required = atributos.filter(isRequired);
      const optional = atributos.filter(function (a) {
        return !isRequired(a) && !(a.tags && a.tags.hidden);
      });

      if (required.length) {
        html += '<div class="cam-attr-section"><h3 class="cam-attr-section__title">Atributos obrigatórios</h3><div class="cam-attr-grid">';
        required.forEach(function (a) {
          html += renderField(a, iniciais[a.id]);
        });
        html += "</div></div>";
      }
      if (optional.length) {
        html +=
          '<details class="cam-attr-optional"><summary>Atributos opcionais (' +
          optional.length +
          ')</summary><div class="cam-attr-grid">';
        var primeiros = optional.slice(0, 40);
        var restantes = optional.slice(40).filter(function (a) {
          return temValorInicial(iniciais[a.id]);
        });
        primeiros.concat(restantes).forEach(function (a) {
          html += renderField(a, iniciais[a.id]);
        });
        html += "</div></details>";
      }
    }

    container.innerHTML = html;

    function notify() {
      if (typeof opts.onChange === "function") {
        opts.onChange(collect(container));
      }
    }

    container.addEventListener("change", notify);
    container.addEventListener("input", notify);

    return {
      collect: function () {
        return collect(container);
      },
      getRequiredIds: function () {
        return getRequiredIds(container);
      },
      destroy: function () {
        container.innerHTML = "";
        container._camAtributos = [];
        container._camIniciais = {};
      },
    };
  }

  global.DynamicAttributesForm = {
    mount: mount,
    collect: collect,
    getRequiredIds: getRequiredIds,
  };
})(typeof window !== "undefined" ? window : global);
