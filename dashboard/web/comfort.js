// Đánh giá tiện nghi theo chuẩn và phân tích lịch sử. Hàm thuần, không đụng DOM.
//
// Nguồn tham chiếu:
// - ASHRAE 55 / ISO 7730: vùng tiện nghi nhiệt, độ ẩm khuyến nghị 30–60% RH, tỉ số ẩm ≤ 12 g/kg.
// - WHO, EPA, biểu đồ Sterling (1985): 40–60% RH hạn chế vi khuẩn, virus, mạt bụi, nấm mốc.
//   Mạt bụi phát triển mạnh trên 60% RH; nấm mốc khi RH ≥ 70% kéo dài.
// - Thang điểm sương của NWS (Mỹ): < 10 °C khô, 10–16 dễ chịu, 16–18 hơi ẩm,
//   18–21 khó chịu, ≥ 21 rất oi bức.
// - Chỉ số nhiệt NOAA (Rothfusz): 27–32 °C thận trọng, 32–41 hết sức thận trọng,
//   41–54 nguy hiểm, > 54 cực kỳ nguy hiểm.
"use strict";

const Comfort = (() => {
  // ------------------------------------------------------------ vật lý
  function svp(t) { return 6.112 * Math.exp((17.62 * t) / (243.12 + t)); } // hPa, Magnus
  function dewPoint(t, rh) {
    const g = Math.log(Math.max(rh, 1) / 100) + (17.62 * t) / (243.12 + t);
    return (243.12 * g) / (17.62 - g);
  }
  function absHumidity(t, rh) { // g/m³
    return (svp(t) * rh * 2.1674) / (273.15 + t);
  }
  function mixingRatio(t, rh, p = 1013.25) { // g/kg không khí khô
    const pv = (svp(t) * rh) / 100;
    return (622 * pv) / (p - pv);
  }
  function heatIndex(t, rh) { // NOAA, °C
    const f = t * 1.8 + 32;
    let hi = 0.5 * (f + 61 + (f - 68) * 1.2 + rh * 0.094);
    if ((hi + f) / 2 >= 80) {
      hi = -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh
        - 0.00683783 * f * f - 0.05481717 * rh * rh + 0.00122874 * f * f * rh
        + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh;
      if (rh < 13 && f >= 80 && f <= 112) hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(f - 95)) / 17);
      else if (rh > 85 && f >= 80 && f <= 87) hi += ((rh - 85) / 10) * ((87 - f) / 5);
    }
    return (hi - 32) / 1.8;
  }

  // ------------------------------------------------------------ đánh giá hiện tại
  // level: 0 lý tưởng, 1 chấp nhận, 2 khó chịu, 3 xấu/nguy hiểm
  function evaluate(t, rh) {
    const dp = dewPoint(t, rh);
    const hi = heatIndex(t, rh);
    const ah = absHumidity(t, rh);
    const w = mixingRatio(t, rh);
    const tags = new Set();
    const items = [];

    // 1. Độ ẩm tương đối (WHO/ASHRAE, Sterling)
    {
      let level, text;
      if (rh >= 40 && rh <= 60) { level = 0; text = "Lý tưởng (40–60%)"; }
      else if (rh > 60 && rh < 70) { level = 1; text = "Hơi cao: mạt bụi phát triển trên 60%"; tags.add("humid"); }
      else if (rh >= 30 && rh < 40) { level = 1; text = "Hơi thấp: da, mắt dễ khô dưới 40%"; tags.add("dry"); }
      else if (rh >= 70 && rh < 80) { level = 2; text = "Cao: nấm mốc phát triển khi ≥ 70% kéo dài"; tags.add("humid"); }
      else if (rh >= 25 && rh < 30) { level = 2; text = "Thấp: dưới mức tối thiểu 30% của ASHRAE"; tags.add("dry"); }
      else if (rh >= 80) { level = 3; text = "Rất cao: nguy cơ nấm mốc, đọng nước"; tags.add("humid"); }
      else { level = 3; text = "Rất khô: kích ứng hô hấp, tĩnh điện"; tags.add("dry"); }
      items.push({ key: "rh", name: "Độ ẩm tương đối", value: `${rh.toFixed(0)}%`, level, text, ref: "WHO, ASHRAE 55" });
    }

    // 2. Nhiệt độ (vùng tiện nghi ASHRAE 55, trang phục mùa hè ở Việt Nam)
    {
      let level, text;
      if (t >= 23 && t <= 27) { level = 0; text = "Trong vùng tiện nghi 23–27 °C"; }
      else if (t > 27 && t <= 29) { level = 1; text = "Hơi ấm"; tags.add("hot"); }
      else if (t >= 20 && t < 23) { level = 1; text = "Hơi mát"; tags.add("cold"); }
      else if (t > 29 && t <= 32) { level = 2; text = "Nóng"; tags.add("hot"); }
      else if (t >= 17 && t < 20) { level = 2; text = "Lạnh"; tags.add("cold"); }
      else if (t > 32) { level = 3; text = "Rất nóng"; tags.add("hot"); }
      else { level = 3; text = "Rất lạnh"; tags.add("cold"); }
      items.push({ key: "t", name: "Nhiệt độ", value: `${t.toFixed(1)} °C`, level, text, ref: "ASHRAE 55" });
    }

    // 3. Điểm sương: cảm giác oi bức thực sự (NWS)
    {
      let level, text;
      if (dp < 10) { level = rh < 30 ? 1 : 0; text = "Không khí khô ráo"; }
      else if (dp < 16) { level = 0; text = "Dễ chịu"; }
      else if (dp < 18) { level = 1; text = "Hơi ẩm, vẫn chấp nhận được"; }
      else if (dp < 21) { level = 2; text = "Oi, khó chịu với nhiều người"; tags.add("humid"); }
      else if (dp < 24) { level = 3; text = "Rất oi bức"; tags.add("humid"); }
      else { level = 3; text = "Ngột ngạt"; tags.add("humid"); }
      items.push({ key: "dp", name: "Điểm sương", value: `${dp.toFixed(1)} °C`, level, text, ref: "Thang NWS" });
    }

    // 4. Chỉ số nhiệt (NOAA)
    {
      let level, text;
      if (hi < 27) { level = 0; text = "Không có nguy cơ nhiệt"; }
      else if (hi < 32) { level = 1; text = "Thận trọng: mệt nếu vận động lâu"; tags.add("hot"); }
      else if (hi < 41) { level = 2; text = "Hết sức thận trọng: có thể say nóng, chuột rút"; tags.add("hot"); }
      else { level = 3; text = "Nguy hiểm: dễ say nắng, kiệt sức vì nóng"; tags.add("hot"); }
      items.push({ key: "hi", name: "Chỉ số nhiệt", value: `${hi.toFixed(1)} °C`, level, text, ref: "NOAA" });
    }

    // 5. Đọng sương, nấm mốc: bề mặt lạnh hơn không khí vài độ sẽ chạm điểm sương
    {
      const gap = t - dp;
      let level, text;
      if (gap < 2) { level = 3; text = "Sát điểm sương: nước có thể đọng trên tường, kính"; }
      else if (rh >= 70) { level = 2; text = "RH ≥ 70%: nấm mốc có thể phát triển sau vài giờ"; }
      else if (gap < 5) { level = 1; text = "Bề mặt lạnh (góc tường, cửa kính) có thể đọng hơi"; }
      else { level = 0; text = "Thấp"; }
      items.push({ key: "mold", name: "Nguy cơ đọng sương, nấm mốc", value: `cách ${gap.toFixed(1)} °C`, level, text, ref: "ASHRAE, WHO" });
    }

    // 6. Tỉ số ẩm: giới hạn trên của ASHRAE 55 là 12 g/kg
    {
      const level = w > 14 ? 2 : w > 12 ? 1 : 0;
      items.push({ key: "w", name: "Hơi nước trong không khí", value: `${ah.toFixed(1)} g/m³`, level,
        text: level ? `${w.toFixed(1)} g/kg, vượt giới hạn 12 g/kg` : `${w.toFixed(1)} g/kg, trong giới hạn 12 g/kg`, ref: "ASHRAE 55" });
    }

    const level = Math.max(...items.map((i) => i.level));
    return { level, items, tags: [...tags], dp, hi, ah, w };
  }

  // ------------------------------------------------------------ phân tích lịch sử
  // h: mảng [t(ms), rh, temp|null, flags] (flags: 1 phun sương, 2 hút ẩm), tăng dần theo t
  const GAP_MS = 5 * 60e3; // khoảng trống lớn hơn = mất số liệu

  function slopePerHour(pts) {
    if (pts.length < 4) return null;
    const t0 = pts[0][0];
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [t, y] of pts) {
      const x = (t - t0) / 3600e3;
      n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    const den = n * sxx - sx * sx;
    return Math.abs(den) < 1e-12 ? null : (n * sxy - sx * sy) / den;
  }

  // Tách thành các đoạn liên tục có cùng trạng thái máy
  function segments(pts, pick) {
    const out = [];
    let cur = null;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const key = pick(p);
      const gap = i && p[0] - pts[i - 1][0] > GAP_MS;
      if (!cur || cur.key !== key || gap) { cur = { key, pts: [] }; out.push(cur); }
      cur.pts.push(p);
    }
    return out;
  }

  function analyze(h, now, th) {
    const DAY = 24 * 3600e3;
    const pts = h.filter((p) => now - p[0] <= DAY && typeof p[1] === "number");
    if (pts.length < 2) return null;

    // thời lượng mỗi điểm đại diện (tới điểm kế tiếp, tối đa GAP_MS)
    const dur = pts.map((p, i) => {
      const next = i + 1 < pts.length ? pts[i + 1][0] : Math.min(now, p[0] + 10e3);
      return Math.min(Math.max(next - p[0], 0), GAP_MS);
    });
    const total = dur.reduce((a, b) => a + b, 0);
    if (total < 30 * 60e3) return { coverageH: total / 3600e3, tooShort: true };

    const share = (f) => pts.reduce((a, p, i) => a + (f(p) ? dur[i] : 0), 0);
    const hours = (f) => share(f) / 3600e3;
    const rhs = pts.map((p) => p[1]);
    const temps = pts.map((p) => p[2]).filter((v) => typeof v === "number");
    const iMax = rhs.indexOf(Math.max(...rhs)), iMin = rhs.indexOf(Math.min(...rhs));

    const res = {
      coverageH: total / 3600e3,
      since: pts[0][0],
      ideal: share((p) => p[1] >= 40 && p[1] <= 60) / total,
      inBand: share((p) => p[1] >= th.low && p[1] <= th.high) / total,
      hAbove60: hours((p) => p[1] > 60),
      hAbove70: hours((p) => p[1] >= 70),
      hBelow30: hours((p) => p[1] < 30),
      rhAvg: pts.reduce((a, p, i) => a + p[1] * dur[i], 0) / total,
      rhMax: { v: rhs[iMax], t: pts[iMax][0] },
      rhMin: { v: rhs[iMin], t: pts[iMin][0] },
      tAvg: temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null,
      tMax: temps.length ? Math.max(...temps) : null,
      mistH: hours((p) => p[3] & 1),
      dehumH: hours((p) => p[3] & 2),
      longest70: 0,
    };

    // đoạn dài nhất liên tục ≥ 70%
    for (const s of segments(pts, (p) => p[1] >= 70)) {
      if (!s.key) continue;
      const len = s.pts[s.pts.length - 1][0] - s.pts[0][0];
      res.longest70 = Math.max(res.longest70, len / 3600e3);
    }

    // tốc độ thay đổi RH theo trạng thái máy (chỉ xét đoạn ≥ 8 phút)
    const rate = (flag) => {
      let w = 0, sum = 0;
      for (const s of segments(pts, (p) => (p[3] || 0) & 3)) {
        if (s.key !== flag) continue;
        const len = s.pts[s.pts.length - 1][0] - s.pts[0][0];
        if (len < 8 * 60e3) continue;
        // bỏ 3 phút đầu: máy cần thời gian để có tác dụng
        const body = s.pts.filter((p) => p[0] - s.pts[0][0] >= 3 * 60e3);
        const k = slopePerHour(body);
        if (k != null) { sum += k * len; w += len; }
      }
      return w ? { perHour: sum / w, hours: w / 3600e3 } : null;
    };
    res.rateOff = rate(0);
    res.rateMist = rate(1);
    res.rateDehum = rate(2);

    // khung giờ RH cao nhất / thấp nhất (cần dữ liệu ≥ 2 ngày, trải nhiều giờ)
    const byHour = Array.from({ length: 24 }, () => ({ s: 0, n: 0 }));
    for (const p of h) {
      const hr = new Date(p[0]).getHours();
      byHour[hr].s += p[1]; byHour[hr].n++;
    }
    const covered = byHour.filter((b) => b.n >= 3).length;
    const spanDays = (h[h.length - 1][0] - h[0][0]) / DAY;
    if (spanDays >= 1.5 && covered >= 12) {
      const avg = byHour.map((b, i) => ({ i, v: b.n >= 3 ? b.s / b.n : null })).filter((b) => b.v != null);
      avg.sort((a, b) => b.v - a.v);
      res.peakHour = avg[0];
      res.lowHour = avg[avg.length - 1];
    }
    return res;
  }

  // ------------------------------------------------------------ lời khuyên
  // Trả về [{level, text}] sắp theo mức độ, gộp đánh giá hiện tại và lịch sử
  function advise(cur, stats, st, th) {
    const out = [];
    const add = (level, text) => out.push({ level, text });
    const hot = cur && cur.tags.includes("hot");

    if (cur) {
      const by = Object.fromEntries(cur.items.map((i) => [i.key, i]));
      if (by.hi.level >= 2) add(3, "Chỉ số nhiệt cao: uống đủ nước, bật quạt hoặc điều hòa, tránh vận động mạnh trong phòng.");
      if (by.mold.level === 3) add(3, "Không khí sát điểm sương: lau khô cửa kính, tường lạnh; mở hút ẩm hoặc điều hòa để tránh đọng nước.");
      if (by.rh.level >= 2 && cur.tags.includes("humid")) add(by.rh.level, st && (st.mode === "manual" || st.mode === "demo")
        ? "Độ ẩm đang cao: chuyển về Auto hoặc bật máy hút ẩm; đóng cửa sổ nếu ngoài trời ẩm."
        : "Độ ẩm đang cao: đóng cửa sổ, hạn chế phơi đồ hoặc đun nấu trong phòng để máy hút ẩm làm việc hiệu quả.");
      if (by.dp.level >= 2 && !hot) add(2, "Điểm sương cao làm phòng oi dù nhiệt độ không quá nóng: giảm độ ẩm hiệu quả hơn là hạ nhiệt.");
      if (by.dp.level >= 2 && hot) add(2, "Vừa nóng vừa ẩm: điều hòa ở chế độ Dry (khô) giảm cả nhiệt độ lẫn độ ẩm.");
      if (by.rh.level >= 1 && cur.tags.includes("dry")) add(by.rh.level, "Không khí khô: uống nhiều nước, dùng kem dưỡng; có thể đặt chậu nước hoặc bật phun sương.");
      if (by.t.level >= 2 && cur.tags.includes("cold")) add(2, "Phòng lạnh: không khí lạnh nhanh chạm điểm sương, nên tránh để độ ẩm cao.");
    }

    if (stats && !stats.tooShort) {
      if (stats.longest70 >= 1) add(3, `RH ≥ 70% liên tục ${stats.longest70.toFixed(1)} giờ trong 24 giờ qua: đủ để nấm mốc phát triển. Kiểm tra góc tường, tủ quần áo, nên chạy hút ẩm sớm hơn (hạ ngưỡng trên).`);
      else if (stats.hAbove60 >= 4) add(2, `RH trên 60% tổng ${stats.hAbove60.toFixed(1)} giờ: mạt bụi phát triển mạnh, ảnh hưởng người dị ứng. Cân nhắc hạ ngưỡng hút ẩm xuống ${Math.max(50, th.high - 5)}%.`);
      if (stats.hBelow30 >= 2) add(2, `RH dưới 30% tổng ${stats.hBelow30.toFixed(1)} giờ: quá khô theo ASHRAE, cân nhắc nâng ngưỡng phun sương.`);

      if (stats.rateDehum && stats.rateDehum.hours >= 0.3) {
        const k = stats.rateDehum.perHour;
        if (k > -0.5) add(2, `Máy hút ẩm đã chạy ${stats.rateDehum.hours.toFixed(1)} giờ nhưng RH gần như không giảm (${fmtRate(k)}). Kiểm tra cửa đã đóng, bình nước có đầy, máy có thực sự chạy.`);
        else add(0, `Máy hút ẩm giảm RH khoảng ${fmtRate(k)}; từ ${th.high}% về ${th.target}% mất khoảng ${Math.round(((th.high - th.target) / -k) * 60)} phút.`);
      }
      if (stats.rateMist && stats.rateMist.hours >= 0.3) {
        const k = stats.rateMist.perHour;
        if (k < 0.5) add(2, `Máy phun sương đã chạy ${stats.rateMist.hours.toFixed(1)} giờ nhưng RH gần như không tăng (${fmtRate(k)}). Kiểm tra nước trong bình, phòng có thoáng gió quá không.`);
        else add(0, `Máy phun sương tăng RH khoảng ${fmtRate(k)}; từ ${th.low}% lên ${th.target}% mất khoảng ${Math.round(((th.target - th.low) / k) * 60)} phút.`);
      }
      if (stats.rateOff && stats.rateOff.hours >= 1) {
        const k = stats.rateOff.perHour;
        if (k > 1.5) add(1, `Khi tắt máy, RH tự tăng khoảng ${fmtRate(k)}: phòng hấp ẩm nhanh (cửa mở, nhiều người, phơi đồ, nấu ăn). Hạn chế nguồn ẩm sẽ giảm thời gian chạy máy.`);
        else if (k < -1.5) add(1, `Khi tắt máy, RH tự giảm khoảng ${fmtRate(-k)}: phòng thoát ẩm nhanh, có thể do điều hòa hoặc gió lùa.`);
      }
      if (stats.peakHour && stats.peakHour.v - stats.lowHour.v >= 5) {
        add(1, `Theo các ngày trước, RH thường cao nhất khoảng ${stats.peakHour.i} giờ (${stats.peakHour.v.toFixed(0)}%) và thấp nhất khoảng ${stats.lowHour.i} giờ (${stats.lowHour.v.toFixed(0)}%). Nên đóng cửa sổ hoặc chủ động hút ẩm trước khung giờ cao điểm.`);
      }
      if (stats.inBand >= 0.9 && !out.some((o) => o.level >= 2)) add(0, `Độ ẩm nằm trong dải ${th.low}–${th.high}% ${(stats.inBand * 100).toFixed(0)}% thời gian: hệ thống đang giữ phòng ổn định.`);
    }

    if (!out.length) add(0, "Không khí trong phòng đang tốt, chưa cần làm gì thêm.");
    return out.sort((a, b) => b.level - a.level);
  }

  function fmtRate(k) {
    return `${k >= 0 ? "+" : "−"}${Math.abs(k).toFixed(1)}%/giờ`;
  }

  return { evaluate, analyze, advise, dewPoint, heatIndex, absHumidity };
})();
