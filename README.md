<p align="center">
  <img src="public/images/dve-pdf-logo.png" width="112" alt="DVE-PDF">
</p>

<h1 align="center">DVE-PDF</h1>

<p align="center">
  <b>Bộ công cụ PDF tiếng Việt chuyên cho Ký duyệt, Thêm ý kiến &amp; Xử lý tài liệu văn phòng trên Windows, macOS và Linux.</b><br>
  Phát triển bởi <b>Nguyễn Minh Tiến</b> · Xử lý 100% trực tiếp trên máy tính, tài liệu không rời khỏi thiết bị.
</p>

<p align="center">
  <a href="https://github.com/nguyenminhtienedu/DVEPDF-releases/releases/latest"><img src="https://img.shields.io/github/v/release/nguyenminhtienedu/DVEPDF-releases?label=Phi%C3%AAn%20b%E1%BA%A3n&color=0b79f7" alt="Phiên bản"></a>
  <a href="https://github.com/nguyenminhtienedu/DVEPDF-releases/releases"><img src="https://img.shields.io/github/downloads/nguyenminhtienedu/DVEPDF-releases/total?label=L%C6%B0%E1%BB%A3t%20t%E1%BA%A3i&color=0b79f7" alt="Lượt tải"></a>
  <img src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-0b79f7" alt="Windows | macOS | Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Gi%E1%BA%A5y%20ph%C3%A9p-AGPL--3.0-0b79f7" alt="AGPL-3.0"></a>
</p>

<p align="center">
  <a href="https://github.com/nguyenminhtienedu/DVEPDF-releases/releases/latest"><b>⬇ Tải DVE-PDF</b></a>
  &nbsp;·&nbsp;
  <a href="#tính-năng-nổi-bật">Tính năng</a>
  &nbsp;·&nbsp;
  <a href="#cài-đặt">Cài đặt</a>
  &nbsp;·&nbsp;
  <a href="#build-từ-mã-nguồn">Build từ mã nguồn</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/nguyenminhtienedu/DVEPDF-releases/issues">Báo lỗi</a>
</p>

## Tính năng nổi bật

- **An toàn & Offline 100%:** Toàn bộ thao tác xem, ký, thêm ý kiến, ghép, tách, nén, chuyển đổi và OCR chạy trực tiếp trên máy tính; không tải tài liệu lên máy chủ, không cần tài khoản.
- **Ký duyệt & Thêm ý kiến chuyên văn bản:**
  - **Ký tay** trực tiếp trên trang tài liệu.
  - **Chèn ảnh chữ ký / con dấu:** giữ nguyên màu sắc (dấu đỏ), ghi nhớ lịch sử các ảnh chữ ký đã dùng để chọn lại nhanh chóng.
  - **Thêm ý kiến:** mặc định phông **Times New Roman**, hỗ trợ gõ tiếng Việt, căn lề trái/giữa/phải/đều hai bên, chỉnh cỡ chữ, màu chữ, nền và khung viền.
  - **Khóa sửa nội dung gốc:** bảo toàn toàn vẹn nội dung PDF gốc, vẫn cho phép thêm chữ ký, hình ảnh và ý kiến; xác minh ghi tệp thực tế khi Lưu / Lưu thành.
- **Đọc, sắp xếp & ghép tài liệu linh hoạt:**
  - Thanh trang thu nhỏ bên trái hỗ trợ kéo-thả sắp xếp, di chuyển, xóa trang và kéo tệp từ bên ngoài vào để thêm trang.
  - **Ghép PDF (`Merge PDF`):** hỗ trợ chọn và ghép cả tệp **PDF** lẫn định dạng **ảnh** (`PNG`, `JPG/JPEG`, `WebP`, `BMP`, `GIF`, `SVG`).
  - **Đánh số trang:** tùy chọn vùng trang bắt đầu đánh số và giá trị số bắt đầu kèm xem trước trực quan.
- **Hộp thoại In chuyên sâu:**
  - Chọn máy in, **Thuộc tính máy in (`Properties…`)** mở trình cài đặt gốc của driver máy in Windows, Số bản, In theo bộ (`Collate`), In đen trắng, In dạng ảnh.
  - Chọn khoảng trang, tập trang (tất cả / lẻ / chẵn), đảo ngược thứ tự trang, in 2 mặt, Tự xoay khớp khổ giấy, Căn giữa trang.
  - Chế độ **Co giãn** (100%, vừa khổ, thu nhỏ, tỉ lệ `%`), **Nhiều trang / tờ** (`2, 4, 6, 9, 16`), **In sách (`Booklet`)** và khung **Xem trước có thu phóng (`50%–300%`, vừa khung, `Ctrl + cuộn chuột`)**.
- **Giao diện Sáng / Tối & Tự động cập nhật:** mặc định giao diện Sáng gọn mắt, chuyển nhanh Sáng/Tối, tự động kiểm tra bản phát hành mới trên GitHub Releases và cập nhật một bước với bản cài Windows (`Setup.exe`).

| Nhóm công cụ            | Một số chức năng chính                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Ký & Ghi chú**        | Ký tay, chèn ảnh chữ ký / dấu (nhớ chữ ký cũ), thêm ý kiến căn lề, đánh số trang, đóng dấu mờ (Watermark)  |
| **Sắp xếp & Quản lý**   | Ghép PDF & Ảnh, chia PDF, trích xuất, xóa, xoay, sắp xếp trang kéo-thả, thêm trang trống                   |
| **Chuyển từ PDF**       | PDF sang Word, Excel, văn bản, JPG/PNG/WebP, trích xuất ảnh                                                |
| **Chuyển sang PDF**     | Word, Excel, PowerPoint, ảnh (JPG, PNG, WebP, HEIC…), văn bản, email, Markdown                             |
| **Tối ưu & Bảo mật**    | Nén PDF, sửa PDF lỗi, PDF lưu trữ (PDF/A), đặt/gỡ mật khẩu, OCR tiếng Việt & tiếng Anh offline             |

## Cài đặt

Tải bản phát hành mới nhất tại trang [**Releases**](https://github.com/nguyenminhtienedu/DVEPDF-releases/releases/latest):

| Hệ điều hành                  | Tên tệp                                                            | Ghi chú                                                                                              |
| ----------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Windows 10/11 (64-bit)        | `DVE-PDF-<phiên bản>-Windows-x64-Setup.exe`                        | **Khuyên dùng.** Cài đặt cho tài khoản hiện tại, không cần quyền Admin, hỗ trợ tự động cập nhật.     |
| Windows 10/11 (64-bit)        | `DVE-PDF-<phiên bản>-Windows-x64-Portable.exe`                     | Chạy trực tiếp không cần cài đặt, tiện chép USB.                                                     |
| macOS (Apple Silicon M1+)     | `DVE-PDF-<phiên bản>-macOS-arm64.dmg`                              | Mở tệp `.dmg` và kéo `DVE-PDF` vào Applications.                                                     |
| macOS (Intel)                 | `DVE-PDF-<phiên bản>-macOS-x64.dmg`                                | Mở tệp `.dmg` và kéo `DVE-PDF` vào Applications.                                                     |
| Ubuntu / Debian               | `DVE-PDF-<phiên bản>-Linux-amd64.deb`                              | `sudo apt install ./DVE-PDF-<phiên bản>-Linux-amd64.deb`                                             |
| Linux khác                    | `DVE-PDF-<phiên bản>-Linux-x86_64.AppImage`                        | `chmod +x` rồi chạy trực tiếp.                                                                       |

> **Lưu ý khi mở bộ cài chưa ký số:**
> - **Windows SmartScreen:** bấm **More info › Run anyway**.
> - **macOS Gatekeeper:** chuột phải vào `DVE-PDF` › **Open**, hoặc chạy `xattr -cr /Applications/DVE-PDF.app` trong Terminal.

### Bộ xử lý đi kèm & tải bổ sung

- **Có sẵn trong bộ cài:** Tesseract OCR (tiếng Việt & tiếng Anh), CoherentPDF (`cpdf`).
- **Tải theo nhu cầu (lưu offline vĩnh viễn sau lần đầu):** PyMuPDF, Ghostscript, LibreOffice. Có thể quản lý hoặc cài đặt từ thư mục offline tại **Cài đặt › Bộ xử lý**.

## Chính sách quyền riêng tư

- **Không thu thập dữ liệu:** DVE-PDF không yêu cầu đăng nhập, không gắn mã theo dõi hành vi, không có quảng cáo và không gửi tệp hay nội dung PDF lên bất kỳ máy chủ nào.
- **Kết nối mạng tùy chọn:** Ứng dụng chỉ kết nối Internet khi bạn tải bộ xử lý nặng lần đầu, kiểm tra/tải bản cập nhật từ `github.com` / `api.github.com`, hoặc dùng ký/đóng dấu thời gian (TSA) do bạn chọn.
- **Lưu trữ cục bộ:** Cài đặt giao diện, lịch sử chữ ký đã chọn, danh sách tệp mở gần đây và bộ xử lý đã tải chỉ nằm trên máy của bạn.

## Build từ mã nguồn

Yêu cầu Node.js 20+ (khuyên dùng Node.js 22):

```bash
npm install

npm run desktop              # Build và chạy ứng dụng Desktop
npm run desktop:build        # Chỉ build mã nguồn Desktop
npm run desktop:dist         # Đóng gói Setup.exe & Portable.exe (Windows x64) vào release/
npm run desktop:modules-pack # Đóng gói bộ xử lý để cài offline
```

Khi chạy trên Windows từ terminal VS Code, nếu có biến môi trường `ELECTRON_RUN_AS_NODE`, cần gỡ biến này trước khi khởi chạy Electron (`Remove-Item Env:ELECTRON_RUN_AS_NODE`). Đẩy tag phiên bản dạng `v1.0.x` lên GitHub sẽ tự động kích hoạt workflow [.github/workflows/desktop-release.yml](.github/workflows/desktop-release.yml) để build và đính kèm bộ cài cho Windows, macOS và Linux.

## Thay đổi so với BentoPDF gốc

**DVE-PDF** được **Nguyễn Minh Tiến** phát triển (năm 2026) dựa trên mã nguồn mở [BentoPDF](https://github.com/alam00000/bentopdf) `2.8.8` với trọng tâm cho nghiệp vụ văn bản tiếng Việt trên máy tính:

- Đóng gói hoàn chỉnh bằng Electron (`desktop/`) với giao thức `app://` chạy offline hoàn toàn.
- Tinh chỉnh giao diện Sáng/Tối đồng bộ, mặc định tiếng Việt và phông chữ Times New Roman cho khối thêm ý kiến.
- Khóa/ẩn chỉnh sửa trực tiếp nội dung gốc PDF để tránh làm sai lệch văn bản, tập trung vào ký tay, chèn ảnh chữ ký/dấu và thêm ý kiến căn lề.
- Bổ sung hộp thoại In chuyên sâu (thuộc tính máy in Windows, nhiều trang/tờ, in sách Booklet, thu phóng xem trước), ghép PDF kèm ảnh và cơ chế tự động kiểm tra/cập nhật từ GitHub Releases.

## Giấy phép

Phân phối theo giấy phép [GNU AGPL-3.0](LICENSE):

- Bản quyền mã nguồn gốc: © BentoPDF Contributors.
- Bản quyền phần phát triển và tùy biến DVE-PDF: © 2026 Phát triển bởi **Nguyễn Minh Tiến**.

| Thành phần                                      | Giấy phép  | Nguồn                                                                                                            |
| ----------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------- |
| BentoPDF                                        | AGPL-3.0   | [alam0000/bentopdf](https://github.com/alam0000/bentopdf)                                                      |
| PyMuPDF                                         | AGPL-3.0   | [pymupdf/PyMuPDF](https://github.com/pymupdf/PyMuPDF)                                                            |
| Ghostscript                                     | AGPL-3.0   | [ArtifexSoftware/ghostpdl](https://github.com/ArtifexSoftware/ghostpdl)                                          |
| CoherentPDF (cpdf)                              | AGPL-3.0   | [coherentgraphics/coherentpdf.js](https://github.com/coherentgraphics/coherentpdf.js)                            |
| LibreOffice                                     | MPL-2.0    | [libreoffice.org](https://www.libreoffice.org/about-us/source-code/)                                             |
| Tesseract OCR, tesseract.js và dữ liệu ngôn ngữ | Apache-2.0 | [tesseract-ocr](https://github.com/tesseract-ocr), [naptha/tesseract.js](https://github.com/naptha/tesseract.js) |
