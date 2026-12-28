# Tài liệu dự án

Thư mục chứa báo cáo và slide thuyết trình viết bằng LaTeX. Sơ đồ kiến trúc, quy ước MQTT và kịch bản kiểm thử dự kiến cũng nằm trong [README chính](../README.md).

| Đường dẫn | Nội dung |
| --- | --- |
| [`report/main.tex`](report/main.tex) | Báo cáo đồ án (lớp `report`, 11 chương, có chương Bảo mật) |
| [`slides/slides.tex`](slides/slides.tex) | Slide Beamer 16:9 (theme Madrid, màu mặc định), mỗi slide ghi người trình bày |
| [`common/`](common/) | Phần dùng chung: màu, sơ đồ kiến trúc và máy trạng thái (TikZ) |
| [`figures/`](figures/) | Ảnh chụp trang web (dữ liệu minh họa), ảnh phần cứng thật (`hw-*.jpg`) |

Bản PDF đã biên dịch sẵn: [báo cáo](report/build/main.pdf), [slide](slides/build/slides.pdf). Sửa `.tex` xong thì biên dịch lại để PDF khớp với mã nguồn.

## Biên dịch

Cần XeLaTeX và gói tiếng Việt (Arch: `sudo pacman -S texlive-xetex texlive-langother`), font Noto Serif, Noto Sans, Noto Sans Mono cho slide (báo cáo dùng Latin Modern có sẵn trong TeX).

```bash
cd docs/report && latexmk -xelatex -outdir=build main.tex     # ra build/main.pdf
cd docs/slides && latexmk -xelatex -outdir=build slides.tex   # ra build/slides.pdf
```

Tên thành viên, MSSV, trường và giảng viên: sửa các lệnh `\memberA`, `\memberB`, `\memberC` ở đầu mỗi tệp và các chỗ `\dots` trên trang bìa báo cáo.
