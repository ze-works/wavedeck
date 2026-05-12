# SDC for the Ti375C529 ILA demo
# `clk` comes from on-chip OSC_0. The OSC_0 output frequency varies with the
# `frequency` divider. With DIV1 the nominal output is around 75 MHz.
# We constrain it loosely at 100 MHz (10ns) to give timing headroom.
create_clock -period 10.000 -name clk [get_ports clk]
