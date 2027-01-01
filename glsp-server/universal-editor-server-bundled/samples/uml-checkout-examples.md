# UML checkout examples

Use **Import ZIP** to open any of the projects. The instance diagram opens first. Choose **Back to metamodel** to see the drawn classes and relationships in the graphical editor. Each ZIP contains the JSON metamodel with saved positions, the graphical model, the shape mappings, and a populated instance model. The same files are available separately in the sample folders.

## Sequence diagram

Open [uml-sequence-checkout.zip](uml-sequence-checkout.zip). The diagram shows a shopper placing an order through a checkout UI, checkout service, and payment gateway. It includes synchronous calls, an asynchronous signal, dashed replies, an audit gate, a deletion message, and an `alt` frame with authorized and declined branches.

The four activation bars are `BehaviorExecutionSpecification` instances. Each belongs to a lifeline and references its start and finish occurrences on that lifeline. The shape mapping centers the bar on the dashed track. Adjust its height and position in the instance editor when changing the timing.

To try connecting occurrences, select a message occurrence on a lifeline and drag from a connection point to another occurrence. You can also set **Checkout** as the container and pick a message type from the palette to choose its endpoints by ID. Set a lifeline as the container to add another activation bar.

The execution and interaction notation follows the examples in [UML 2.5.1, chapter 17](https://www.omg.org/spec/UML/2.5.1/PDF).

## Package diagram

Open [uml-package-checkout.zip](uml-package-checkout.zip). The diagram shows application, integrations, shared types, and foundation packages. **Application** contains **Checkout UI** and **Order processing**. **Order processing** contains **Domain**, which owns the **Order** class.

The dashed arrows show a public package import (`«import»`), a private package import (`«access»`), a package merge (`«merge»`), and a usage dependency (`«use»`). Nested packages and class, interface, and data type members are stored through containment. The relationships are model links.

To test deeper nesting, set **Domain** as the container and add a **Package**. Drag from a package connection point to another package to choose an allowed relationship.

The import, merge, and dependency notation follows [UML 2.5.1, chapters 7 and 12](https://www.omg.org/spec/UML/2.5.1/PDF).

## Deep component diagram

Open [uml-component-deep-checkout.zip](uml-component-deep-checkout.zip). The test diagram contains 13 levels of component containment, from **Checkout Platform** to **Bit Parser**. Follow **Order Processing** through **Payments**, **Risk Evaluation**, and **Feature Engine**, then zoom into **Device Signals** and **Fingerprint Decoder** to find **Byte Reader** and **Bit Parser**.

The metamodel uses the same `Component.ownedComponents` composition at every level. Green ports provide an interface and amber ports require one. Delegation connectors carry a boundary port inward, and assembly connectors wire required ports to provided ports. The diagram also includes a realization of **Checkout API** and a dependency on **Telemetry Sink**.

To try a deeper level, set **Bit Parser** as the container and add a **Component** from the palette. Resize the new component inside its parent to continue the nested layout. The component icon, boundary ports, and connector types draw on [UML 2.5.1, chapter 11](https://www.omg.org/spec/UML/2.5.1/PDF).
