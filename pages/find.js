// 업무 창 글자 찾기 막대 (Ctrl+F). 찾기는 메인 프로세스(src/find-bar.ts)가 한다
(() => {
  const input = document.querySelector("input");
  const output = document.querySelector("output");
  const steps = document.querySelectorAll("[data-step]");

  const showSteps = (shown) => {
    for (const button of steps) button.hidden = !shown;
  };
  const search = () => {
    if (!input.value) {
      output.textContent = "";
      showSteps(false);
    }
    window.findBar.query(input.value, false, true);
  };
  const step = (forward) => {
    if (input.value) window.findBar.query(input.value, true, forward);
  };

  input.addEventListener("input", search);
  document.addEventListener("keydown", (event) => {
    // 한글을 조합하는 중의 Enter·Esc는 글자를 마치는 키다
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      window.findBar.close();
    } else if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      step(!event.shiftKey);
    }
  });
  for (const button of steps) {
    button.addEventListener("click", () => {
      step(button.dataset.step === "next");
      input.focus();
    });
  }
  document.querySelector("[data-close]").addEventListener("click", () => window.findBar.close());

  const open = (reopened) => {
    input.focus();
    input.select();
    if (reopened && input.value) search();
  };
  window.findBar.onOpen(open);
  window.findBar.onResult(({ active, total }) => {
    if (!input.value) return;
    output.textContent = total > 0 ? `${active}/${total}` : "결과 없음";
    showSteps(total > 0);
  });
  open(false);
})();
