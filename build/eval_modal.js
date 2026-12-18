await new Promise(r => setTimeout(r, 300));
const M = window.__MONITOR__;
M.mockAlert('down');
await new Promise(r => setTimeout(r, 300));
// 通过真实点击横幅打开详情，验证横幅点击闭环
const banner = document.getElementById('alertBanner');
banner.click();
await new Promise(r => setTimeout(r, 450));
const modalOpen1 = !document.getElementById('alertModal').classList.contains('hidden');
const title1 = document.getElementById('alertModalTitle').textContent;
// 点击“标记已复核”，验证图标保留与状态更新
const markBtn = document.getElementById('btnMarkReviewed');
const svgBefore = markBtn.querySelectorAll('svg').length;
markBtn.click();
await new Promise(r => setTimeout(r, 200));
const svgAfter = markBtn.querySelectorAll('svg').length;
return {
  modalOpen: modalOpen1,
  modalTitle: title1,
  hasShot: document.getElementById('modalShot').src.indexOf('data:image/jpeg') === 0,
  mConf: document.getElementById('mConf').textContent,
  mTarget: document.getElementById('mTarget').textContent,
  bannerRole: banner.getAttribute('role'),
  bannerPointerEvents: getComputedStyle(banner).pointerEvents,
  svgBefore: svgBefore,
  svgAfter: svgAfter,
  reviewText: document.getElementById('mReviewText').textContent,
  mStatus: document.getElementById('mStatus').textContent,
  markDisabled: markBtn.disabled
};
