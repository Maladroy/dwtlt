import type { SakugaToastVariant } from '../components/SakugaBridge';

export interface ToastNotice {
  id: number;
  text: string;
  variant?: SakugaToastVariant;
}

export function inferToastVariant(message: string): SakugaToastVariant {
  const lower = message.toLowerCase();

  if (
    lower.includes('không khớp') ||
    lower.includes('đã có người trả lời') ||
    lower.includes('không thể') ||
    lower.includes('không hợp lệ') ||
    lower.includes('không còn người chơi') ||
    lower.includes('chưa có chỗ trống') ||
    lower.includes('chỉ có thể') ||
    lower.includes('chỉ dùng được') ||
    lower.includes('đang tắt') ||
    lower.includes('cần ít nhất') ||
    lower.includes('điểm năng lượng để') ||
    lower.includes('năng lượng để') ||
    lower.includes('bị chủ phòng tắt tiếng') ||
    lower.includes('tắt tiếng chat của bạn') ||
    lower.includes('(-1 hp)') ||
    lower.includes('hết giờ trả lời') ||
    lower.includes('rớt xuống nước sôi') ||
    lower.includes('bị loại') ||
    lower.includes('mời ra khỏi phòng') ||
    lower.includes('lỗi')
  ) {
    return 'error';
  }

  if (
    lower.includes('hết giờ tầng') ||
    lower.includes('rushed') ||
    lower.includes('ẩn thành trắng') ||
    lower.includes('đăng nhập discord') ||
    lower.includes('rời phòng') ||
    lower.includes('ngắt kết nối')
  ) {
    return 'warning';
  }

  if (
    lower.includes('qua tầng') ||
    lower.includes('hồi +') ||
    lower.includes('làm mới') ||
    lower.includes('mở lại tiếng') ||
    lower.includes('vào vị trí người chơi') ||
    lower.includes('khôi phục skin')
  ) {
    return 'success';
  }

  if (
    lower.includes('ném bóng mực') ||
    lower.includes('kích hoạt túm') ||
    lower.includes('ném thẳng nồi') ||
    lower.includes('dùng nồi đập')
  ) {
    return 'info';
  }

  return 'default';
}
