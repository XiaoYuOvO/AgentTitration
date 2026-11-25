from machine import USBDevice
from transport import composite

composite.configure(USBDevice())
